using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Newtonsoft.Json.Serialization;

namespace SuperLine
{
    public sealed class SuperLineClientOptions
    {
        public IClientTransport Transport;
        /// <summary>The role to connect as; sent in the handshake params so the server's authenticate can check it.</summary>
        public string Role;
        public IDictionary<string, string> Params;
        /// <summary>Default request timeout; 0 waits forever.</summary>
        public int TimeoutMs = 30_000;
        public bool Reconnect = true;
        public double ReconnectBaseMs = 500;
        public double ReconnectMaxMs = 30_000;
        public double ReconnectFactor = 2;
        /// <summary>Ping the server this often and drop the socket when a ping goes unanswered; 0 for none.</summary>
        public int KeepaliveMs;
        /// <summary>How request inputs are written and results read. Default: camelCase properties, dictionary keys kept.</summary>
        public JsonSerializer Json;
        /// <summary>Where callbacks and event handlers run. Default: the SynchronizationContext current at construction, if any.</summary>
        public SynchronizationContext Context;
        /// <summary>Where timers and the client's own continuations run. Default: <see cref="SuperLine.Scheduler.Default"/>.</summary>
        public IScheduler Scheduler;
    }

    public sealed class CallOptions
    {
        public int? TimeoutMs;
        public CancellationToken Cancellation;
    }

    public sealed class Subscription
    {
        readonly Action unsubscribe;
        internal Subscription(Task ready, Action unsubscribe)
        {
            Ready = ready;
            this.unsubscribe = unsubscribe;
        }

        /// <summary>Completes once the server accepted the subscribe; faults with its refusal.</summary>
        public Task Ready { get; }
        public void Unsubscribe() => unsubscribe();
    }

    public enum ClientErrorKind { Connect, Disconnect, Reconnect, Resubscribe, Handler }

    /// <summary>
    /// A connection to a super-line server: requests, events, topics and server→client requests, reconnecting with
    /// backoff. Thread-safe; handlers run on <see cref="SuperLineClientOptions.Context"/>.
    /// </summary>
    public sealed partial class SuperLineClient : IDisposable
    {
        public static JsonSerializer DefaultJson() => JsonSerializer.Create(new JsonSerializerSettings
        {
            ContractResolver = new DefaultContractResolver { NamingStrategy = new CamelCaseNamingStrategy { ProcessDictionaryKeys = false, OverrideSpecifiedNames = false } },
            NullValueHandling = NullValueHandling.Ignore,
            DateParseHandling = DateParseHandling.None,
        });

        /// <summary>Parse JSON from the wire. A string stays a string, whatever it looks like: Newtonsoft's default turns an ISO date into a date.</summary>
        public static JToken ParseJson(string text)
        {
            using (var reader = new JsonTextReader(new System.IO.StringReader(text)) { DateParseHandling = DateParseHandling.None })
            {
                var token = JToken.ReadFrom(reader);
                if (reader.Read()) throw new JsonReaderException("Additional text after the JSON value");
                return token;
            }
        }

        sealed class Pending
        {
            public string Method;
            public string Frame;
            public TaskCompletionSource<JToken> Done;
            public IDisposable Timer;
            public CancellationTokenRegistration Cancel;
            public bool Sent;
        }

        readonly SuperLineClientOptions opts;
        readonly SynchronizationContext context;
        readonly Dictionary<string, string> handshake;
        readonly object gate = new object();
        readonly Dictionary<int, Pending> requests = new Dictionary<int, Pending>();
        readonly Dictionary<string, List<Action<JToken>>> listeners = new Dictionary<string, List<Action<JToken>>>();
        readonly Dictionary<string, List<Action<JToken>>> topicListeners = new Dictionary<string, List<Action<JToken>>>();
        readonly Dictionary<string, TaskCompletionSource<bool>> readyByTopic = new Dictionary<string, TaskCompletionSource<bool>>();
        readonly Dictionary<int, string> subAckById = new Dictionary<int, string>();
        readonly Dictionary<string, Func<JToken, Task<object>>> serverHandlers = new Dictionary<string, Func<JToken, Task<object>>>();
        readonly TaskCompletionSource<bool> envReady = NewSource<bool>();

        IRawConnection conn;
        Hooks hooks;
        int nextId = 1;
        bool closed;
        bool connectedOnce;
        int attempt;
        IDisposable reconnectTimer;
        IDisposable keepaliveTimer;
        bool heard = true;
        JToken env;

        public JsonSerializer Json { get; }
        internal IScheduler Scheduler { get; }
        public string Role => opts.Role;

        public event Action Connected;
        public event Action Reconnected;
        /// <summary>The connection ended: its close code and reason ("" when none came).</summary>
        public event Action<int, string> Disconnected;
        public event Action<Exception, ClientErrorKind> Error;
        /// <summary>The server pushed a new connection env (null for none).</summary>
        public event Action<JToken> EnvChanged;

        public SuperLineClient(SuperLineClientOptions opts)
        {
            this.opts = opts ?? throw new ArgumentNullException(nameof(opts));
            if (opts.Transport == null) throw new ArgumentException("Transport is required", nameof(opts));
            if (string.IsNullOrEmpty(opts.Role)) throw new ArgumentException("Role is required", nameof(opts));
            context = opts.Context ?? SynchronizationContext.Current;
            Scheduler = opts.Scheduler ?? SuperLine.Scheduler.Default;
            Json = opts.Json ?? DefaultJson();
            handshake = new Dictionary<string, string>(opts.Params ?? new Dictionary<string, string>()) { ["role"] = opts.Role };
            Connect();
        }

        public bool IsConnected
        {
            get
            {
                lock (gate) return conn?.Writable ?? false;
            }
        }

        public JToken Env
        {
            get
            {
                lock (gate) return env;
            }
        }

        /// <summary>Completes when the server's first env frame arrives.</summary>
        public Task EnvReady => envReady.Task;

        // ---- requests ----

        /// <summary>
        /// Call a server request. A C# <c>null</c> input sends no input at all, as a JS client's <c>undefined</c> does, for
        /// requests whose input is void; pass <c>JValue.CreateNull()</c> to send a JSON <c>null</c>.
        /// </summary>
        public Task<JToken> Request(string method, object input = null, CallOptions call = null)
        {
            var frame = new JObject { ["t"] = "req", ["i"] = 0, ["m"] = method };
            if (input != null) frame["d"] = ToToken(input);
            return Track(method, frame, call?.TimeoutMs ?? opts.TimeoutMs, call?.Cancellation ?? default);
        }

        public async Task<TOut> Request<TOut>(string method, object input = null, CallOptions call = null)
        {
            var result = await Request(method, input, call).Resume(Scheduler);
            return result == null || result.Type == JTokenType.Null ? default : result.ToObject<TOut>(Json);
        }

        public JToken ToToken(object value) => value == null ? JValue.CreateNull() : value as JToken ?? JToken.FromObject(value, Json);

        Task<JToken> Track(string method, JObject frame, int timeoutMs, CancellationToken cancel)
        {
            Pending op;
            int id;
            lock (gate)
            {
                if (closed) return Task.FromException<JToken>(new SuperLineError(ErrorCodes.Disconnected, "Client closed"));
                id = nextId++;
                frame["i"] = id;
                op = new Pending { Method = method, Frame = frame.ToString(Formatting.None), Done = NewSource<JToken>() };
                requests[id] = op;
                if (conn != null && conn.Writable)
                {
                    conn.Send(op.Frame);
                    op.Sent = true;
                }
            }
            if (timeoutMs > 0)
                op.Timer = Scheduler.After(timeoutMs, () => Settle(id, o => o.Done.TrySetException(new SuperLineError(ErrorCodes.Timeout, $"Request '{method}' timed out"))));
            if (cancel.CanBeCanceled)
                op.Cancel = cancel.Register(() => Settle(id, o => o.Done.TrySetException(new SuperLineError(ErrorCodes.BadRequest, "Aborted"))));
            return op.Done.Task;
        }

        void Settle(int id, Action<Pending> run)
        {
            Pending op;
            lock (gate)
            {
                if (!requests.TryGetValue(id, out op)) return;
                requests.Remove(id);
            }
            op.Timer?.Dispose();
            op.Cancel.Dispose();
            run(op);
        }

        // ---- events, topics, server requests ----

        /// <summary>Listen for a server event. Dispose the result to stop.</summary>
        public IDisposable On(string evt, Action<JToken> handler)
        {
            lock (gate)
            {
                if (!listeners.TryGetValue(evt, out var list)) listeners[evt] = list = new List<Action<JToken>>();
                list.Add(handler);
            }
            return new Disposer(() =>
            {
                lock (gate)
                {
                    if (!listeners.TryGetValue(evt, out var list)) return;
                    list.Remove(handler);
                    if (list.Count == 0) listeners.Remove(evt);
                }
            });
        }

        public IDisposable On<T>(string evt, Action<T> handler) => On(evt, d => handler(d.ToObject<T>(Json)));

        public Subscription Subscribe(string topic, Action<JToken> handler)
        {
            Task ready;
            lock (gate)
            {
                var isNew = !topicListeners.ContainsKey(topic);
                if (isNew) topicListeners[topic] = new List<Action<JToken>>();
                topicListeners[topic].Add(handler);
                if (isNew)
                {
                    var d = NewSource<bool>();
                    readyByTopic[topic] = d;
                    ready = d.Task;
                    if (conn != null && conn.Writable) SendSub(topic);
                }
                else ready = readyByTopic.TryGetValue(topic, out var r) ? r.Task : Task.CompletedTask;
            }
            var active = 1;
            return new Subscription(ready, () =>
            {
                if (Interlocked.Exchange(ref active, 0) == 0) return;
                lock (gate)
                {
                    if (!topicListeners.TryGetValue(topic, out var list)) return;
                    list.Remove(handler);
                    if (list.Count > 0) return;
                    topicListeners.Remove(topic);
                    readyByTopic.Remove(topic);
                    SendFrame(new JObject { ["t"] = "unsub", ["c"] = topic });
                }
            });
        }

        /// <summary>Answer a server→client request. A thrown <see cref="SuperLineError"/> reaches the server with its code.</summary>
        public void Implement(string name, Func<JToken, Task<object>> handler)
        {
            lock (gate)
            {
                if (serverHandlers.ContainsKey(name)) throw new InvalidOperationException($"A handler for '{name}' is already registered");
                serverHandlers[name] = handler;
            }
        }

        // ---- connection ----

        void Connect()
        {
            Hooks h;
            lock (gate)
            {
                if (closed) return;
                h = hooks = new Hooks(this);
            }
            var c = opts.Transport.Connect(handshake, h);
            lock (gate)
            {
                if (hooks == h) conn = c;
            }
        }

        sealed class Hooks : ITransportHooks
        {
            readonly SuperLineClient client;
            public Hooks(SuperLineClient client) => this.client = client;
            public void OnOpen() => client.OnOpen(this);
            public void OnMessage(string text) => client.OnMessage(this, text);
            public void OnClose(int code, string reason) => client.OnClose(this, code, reason);
        }

        void OnOpen(Hooks h)
        {
            bool reconnect;
            lock (gate)
            {
                if (h != hooks || closed) return;
                attempt = 0;
                StartKeepalive();
                foreach (var op in requests.Values)
                {
                    if (op.Sent) continue;
                    conn?.Send(op.Frame);
                    op.Sent = true;
                }
                foreach (var topic in topicListeners.Keys) SendSub(topic);
                foreach (var sub in rowSubs.Values) SendRowSub(sub);
                reconnect = connectedOnce;
                connectedOnce = true;
            }
            if (reconnect) Fire(() => Reconnected?.Invoke(), ClientErrorKind.Reconnect);
            else Fire(() => Connected?.Invoke(), ClientErrorKind.Connect);
        }

        void OnClose(Hooks h, int code, string reason)
        {
            var dropped = new List<Pending>();
            lock (gate)
            {
                if (h != hooks) return;
                hooks = null;
                conn = null;
                if (code == 4401) closed = true;
                StopKeepalive();
                foreach (var kv in requests.Where(kv => kv.Value.Sent || closed || !opts.Reconnect).ToList())
                {
                    requests.Remove(kv.Key);
                    dropped.Add(kv.Value);
                }
                subAckById.Clear();
                rowAckById.Clear();
                if (!closed && opts.Reconnect)
                {
                    var delay = Backoff.Delay(attempt++, opts.ReconnectBaseMs, opts.ReconnectMaxMs, opts.ReconnectFactor);
                    reconnectTimer?.Dispose();
                    reconnectTimer = Scheduler.After(delay, Connect);
                }
            }
            if (closed) FailRows();
            Fire(() => Disconnected?.Invoke(code, reason), ClientErrorKind.Disconnect);
            foreach (var op in dropped)
            {
                op.Timer?.Dispose();
                op.Cancel.Dispose();
                op.Done.TrySetException(code == 4401
                    ? new SuperLineError(ErrorCodes.Unauthorized, "The server refused the credential")
                    : new SuperLineError(ErrorCodes.Disconnected, "Connection closed"));
            }
        }

        void OnMessage(Hooks h, string text)
        {
            JObject frame;
            try
            {
                frame = (JObject)ParseJson(text);
            }
            catch
            {
                return;
            }
            var t = (string)frame["t"];
            lock (gate)
            {
                if (h != hooks) return;
                heard = true;
                if (t == "ping")
                {
                    SendFrame(new JObject { ["t"] = "pong" });
                    return;
                }
            }
            switch (t)
            {
                case "res":
                {
                    var id = (int)frame["i"];
                    if (TakeSubAck(id, out var ready))
                    {
                        ready?.TrySetResult(true);
                        return;
                    }
                    if (TakeRowAck(id, frame["d"], null)) return;
                    Settle(id, op => op.Done.TrySetResult(frame["d"]));
                    return;
                }
                case "err":
                {
                    var err = new SuperLineError((string)frame["code"], (string)frame["m"], frame["d"]);
                    if (frame["i"] == null)
                    {
                        Fire(() => Error?.Invoke(err, ClientErrorKind.Connect), ClientErrorKind.Connect);
                        return;
                    }
                    var id = (int)frame["i"];
                    if (TakeSubAck(id, out var ready, denied: true))
                    {
                        ready?.TrySetException(err);
                        return;
                    }
                    if (TakeRowAck(id, null, err)) return;
                    Settle(id, op => op.Done.TrySetException(err));
                    return;
                }
                case "evt":
                    Deliver(listeners, (string)frame["e"], frame["d"]);
                    return;
                case "pub":
                    Deliver(topicListeners, (string)frame["c"], frame["d"]);
                    return;
                case "env":
                    lock (gate) env = frame["d"];
                    envReady.TrySetResult(true);
                    Fire(() => EnvChanged?.Invoke(frame["d"]), ClientErrorKind.Handler);
                    return;
                case "cchg":
                    RowChanged(frame);
                    return;
                case "sreq":
                    _ = HandleServerRequest(frame);
                    return;
                case "end":
                {
                    var err = new SuperLineError((string)frame["code"], (string)frame["m"]);
                    if ((string)frame["kind"] == "topic")
                        lock (gate)
                        {
                            var c = (string)frame["c"];
                            topicListeners.Remove(c);
                            readyByTopic.Remove(c);
                        }
                    Fire(() => Error?.Invoke(err, ClientErrorKind.Resubscribe), ClientErrorKind.Resubscribe);
                    return;
                }
            }
        }

        bool TakeSubAck(int id, out TaskCompletionSource<bool> ready, bool denied = false)
        {
            ready = null;
            lock (gate)
            {
                if (!subAckById.TryGetValue(id, out var topic)) return false;
                subAckById.Remove(id);
                if (readyByTopic.TryGetValue(topic, out ready)) readyByTopic.Remove(topic);
                if (denied) topicListeners.Remove(topic);
                return true;
            }
        }

        void Deliver(Dictionary<string, List<Action<JToken>>> map, string name, JToken data)
        {
            Action<JToken>[] handlers;
            lock (gate)
            {
                if (!map.TryGetValue(name, out var list)) return;
                handlers = list.ToArray();
            }
            Fire(() =>
            {
                foreach (var handler in handlers) handler(data);
            }, ClientErrorKind.Handler);
        }

        async Task HandleServerRequest(JObject frame)
        {
            var id = (int)frame["i"];
            var name = (string)frame["m"];
            Func<JToken, Task<object>> handler;
            lock (gate) serverHandlers.TryGetValue(name, out handler);
            if (handler == null)
            {
                lock (gate) SendFrame(new JObject { ["t"] = "serr", ["i"] = id, ["code"] = ErrorCodes.NotFound, ["m"] = $"No handler for {name}" });
                return;
            }
            JObject reply;
            try
            {
                var output = await Run(() => handler(frame["d"])).Resume(Scheduler);
                reply = new JObject { ["t"] = "sres", ["i"] = id, ["d"] = ToToken(output) };
            }
            catch (Exception e)
            {
                var se = e as SuperLineError ?? new SuperLineError(ErrorCodes.Internal, "Internal client error");
                reply = new JObject { ["t"] = "serr", ["i"] = id, ["code"] = se.Code, ["m"] = se.Message };
                if (se.Detail != null) reply["d"] = se.Detail;
            }
            lock (gate) SendFrame(reply);
        }

        /// <summary>Runs a handler on the context and hands back its task.</summary>
        Task<object> Run(Func<Task<object>> f)
        {
            if (context == null) return f();
            var done = NewSource<object>();
            context.Post(_ =>
            {
                try
                {
                    f().ContinueWith(t =>
                    {
                        if (t.IsFaulted) done.TrySetException(t.Exception.InnerException);
                        else if (t.IsCanceled) done.TrySetCanceled();
                        else done.TrySetResult(t.Result);
                    }, Scheduler.Tasks);
                }
                catch (Exception e)
                {
                    done.TrySetException(e);
                }
            }, null);
            return done.Task;
        }

        // ---- plumbing ----

        void SendSub(string topic)
        {
            var id = nextId++;
            subAckById[id] = topic;
            SendFrame(new JObject { ["t"] = "sub", ["i"] = id, ["c"] = topic });
        }

        /// <summary>Call holding <see cref="gate"/>.</summary>
        void SendFrame(JObject frame)
        {
            if (conn != null && conn.Writable) conn.Send(frame.ToString(Formatting.None));
        }

        void StartKeepalive()
        {
            if (opts.KeepaliveMs <= 0) return;
            heard = true;
            Keepalive();
        }

        void Keepalive()
        {
            IDisposable timer = null;
            timer = keepaliveTimer = Scheduler.After(opts.KeepaliveMs, () =>
            {
                lock (gate)
                {
                    if (keepaliveTimer != timer) return;
                    if (!heard)
                    {
                        conn?.Terminate();
                        return;
                    }
                    heard = false;
                    SendFrame(new JObject { ["t"] = "ping" });
                    Keepalive();
                }
            });
        }

        void StopKeepalive()
        {
            keepaliveTimer?.Dispose();
            keepaliveTimer = null;
        }

        internal void Post(Action action) => Fire(action, ClientErrorKind.Handler);

        void Fire(Action action, ClientErrorKind kind)
        {
            void Safe()
            {
                try
                {
                    action();
                }
                catch (Exception e)
                {
                    try
                    {
                        Error?.Invoke(e, kind);
                    }
                    catch { }
                }
            }
            if (context == null) Safe();
            else context.Post(_ => Safe(), null);
        }

        static TaskCompletionSource<T> NewSource<T>() => new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);

        public void Close()
        {
            IRawConnection c;
            lock (gate)
            {
                if (closed) return;
                closed = true;
                StopKeepalive();
                reconnectTimer?.Dispose();
                c = conn;
            }
            c?.Close();
            if (c == null)
            {
                List<Pending> pending;
                lock (gate)
                {
                    pending = requests.Values.ToList();
                    requests.Clear();
                }
                foreach (var op in pending) op.Done.TrySetException(new SuperLineError(ErrorCodes.Disconnected, "Client closed"));
                FailRows();
            }
        }

        public void Dispose() => Close();

        sealed class Disposer : IDisposable
        {
            Action dispose;
            public Disposer(Action dispose) => this.dispose = dispose;
            public void Dispose() => Interlocked.Exchange(ref dispose, null)?.Invoke();
        }
    }
}
