using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace SuperLine.Chat
{
    public sealed class ChatClientOptions
    {
        /// <summary>The signed-in user's id. Left null, the client asks the server's <c>whoami</c> request for it.</summary>
        public string UserId;
        /// <summary>How many of a channel's newest messages a <see cref="ChatClient.Messages"/> store holds by default.</summary>
        public int MessageLimit = 200;
    }

    /// <summary>Where a <see cref="ChatClient.History"/> page ended: pass it back to read the page before.</summary>
    public readonly struct HistoryCursor
    {
        public readonly long CreatedAt;
        public readonly string Id;
        public HistoryCursor(long createdAt, string id)
        {
            CreatedAt = createdAt;
            Id = id;
        }
    }

    public sealed class HistoryPage
    {
        /// <summary>Oldest first.</summary>
        public IReadOnlyList<JObject> Messages;
        /// <summary>Null when no older message exists.</summary>
        public HistoryCursor? NextCursor;
    }

    /// <summary>
    /// Live chat rows. It owns a server subscription and opens a new one whenever the user's channel memberships
    /// change, because the server fixes what a subscription may read when it is made.
    /// </summary>
    public sealed class ChatLiveStore
    {
        readonly ChatClient chat;
        readonly Func<LiveRows> open;
        readonly bool newestLast;
        readonly object gate = new object();
        readonly TaskCompletionSource<bool> ready = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        LiveRows live;
        bool closed;
        volatile IReadOnlyList<JObject> rows = Array.Empty<JObject>();

        internal ChatLiveStore(ChatClient chat, Func<LiveRows> open, bool newestLast)
        {
            this.chat = chat;
            this.open = open;
            this.newestLast = newestLast;
            Attach();
        }

        /// <summary>The current rows. The same list until <see cref="Changed"/>.</summary>
        public IReadOnlyList<JObject> Rows => rows;
        public event Action Changed;
        /// <summary>Completes once the first snapshot is in. A refused subscription leaves the store empty.</summary>
        public Task Ready => ready.Task;

        void Attach()
        {
            LiveRows mine;
            lock (gate) mine = live = open();
            mine.Updated += () => Refresh(mine);
            mine.Ready.ContinueWith(t =>
            {
                _ = t.Exception;
                chat.Client.Post(() =>
                {
                    if (!t.IsFaulted) Refresh(mine);
                    ready.TrySetResult(true);
                });
            }, chat.Client.Scheduler.Tasks);
        }

        void Refresh(LiveRows mine)
        {
            lock (gate)
            {
                if (closed || live != mine) return;
                rows = newestLast ? mine.Rows.Reverse().ToArray() : mine.Rows;
            }
            Changed?.Invoke();
        }

        internal void Rekey()
        {
            lock (gate)
            {
                if (closed) return;
                live.Close();
            }
            Attach();
        }

        public void Close()
        {
            lock (gate)
            {
                if (closed) return;
                closed = true;
                live.Close();
            }
            chat.Forget(this);
        }
    }

    /// <summary>
    /// The client half of the server's chat plugin: channels, messages and sending. One instance wraps one connected
    /// client; after a sign-in or sign-out makes a new client, make a new one of these.
    /// </summary>
    public sealed class ChatClient
    {
        internal readonly SuperLineClient Client;
        readonly int messageLimit;
        readonly List<ChatLiveStore> stores = new List<ChatLiveStore>();
        LiveRows watcher;
        string baseline;
        bool closed;

        public ChatClient(SuperLineClient client, ChatClientOptions opts = null)
        {
            Client = client ?? throw new ArgumentNullException(nameof(client));
            messageLimit = opts?.MessageLimit ?? 200;
            Ready = Watch(opts?.UserId);
        }

        /// <summary>Completes once the user's memberships are being watched. Stores work before it does.</summary>
        public Task Ready { get; }
        /// <summary>Null for a guest, and until <see cref="Ready"/>.</summary>
        public string UserId { get; private set; }

        async Task Watch(string userId)
        {
            if (userId == null) userId = (string)(await Client.Request("whoami").Resume(Client.Scheduler) as JObject)?["userId"];
            UserId = userId;
            if (userId == null) return;
            LiveRows w;
            lock (stores)
            {
                if (closed) return;
                w = watcher = Client.Collection("memberships").Subscribe(new CollectionQuery { Filter = Q.Eq("userId", userId) });
            }
            string Channels() => string.Join(",", w.Rows.Select(m => (string)m["channelId"]).OrderBy(c => c, StringComparer.Ordinal));
            w.Updated += () =>
            {
                ChatLiveStore[] open;
                lock (stores)
                {
                    var now = Channels();
                    if (baseline == null || now == baseline) return;
                    baseline = now;
                    open = stores.ToArray();
                }
                foreach (var s in open) s.Rekey();
            };
            await w.Ready.Resume(Client.Scheduler);
            lock (stores) baseline = Channels();
        }

        ChatLiveStore Store(Func<LiveRows> open, bool newestLast = false)
        {
            var store = new ChatLiveStore(this, open, newestLast);
            lock (stores) stores.Add(store);
            return store;
        }

        internal void Forget(ChatLiveStore store)
        {
            lock (stores) stores.Remove(store);
        }

        static CollectionQuery MessageQuery(string channelId, int limit, HistoryCursor? before) => new CollectionQuery
        {
            Filter = before is HistoryCursor b
                ? Q.And(Q.Eq("channelId", channelId), Q.Or(Q.Lt("createdAt", b.CreatedAt), Q.And(Q.Eq("createdAt", b.CreatedAt), Q.Lt("id", b.Id))))
                : Q.Eq("channelId", channelId),
            OrderBy = new[] { new OrderBy("createdAt", true), new OrderBy("id", true) },
            Limit = limit,
        };

        /// <summary>The channels the user can see.</summary>
        public ChatLiveStore Channels() => Store(() => Client.Collection("channels").Subscribe());

        /// <summary>A channel's newest messages, oldest first, kept live.</summary>
        public ChatLiveStore Messages(string channelId, int? limit = null) =>
            Store(() => Client.Collection("messages").Subscribe(MessageQuery(channelId, limit ?? messageLimit, null)), newestLast: true);

        /// <summary>One page of a channel's messages, read once: the newest, or those before a cursor.</summary>
        public async Task<HistoryPage> History(string channelId, HistoryCursor? before = null, int limit = 50)
        {
            limit = Math.Max(1, limit);
            var rows = await Client.Collection("messages").Query(MessageQuery(channelId, limit + 1, before)).Resume(Client.Scheduler);
            var page = rows.Take(limit).ToList();
            var oldest = page.LastOrDefault();
            page.Reverse();
            return new HistoryPage
            {
                Messages = page,
                NextCursor = rows.Count > limit && oldest != null ? new HistoryCursor((long)oldest["createdAt"], (string)oldest["id"]) : (HistoryCursor?)null,
            };
        }

        /// <summary>Send a message; the result is its row. <paramref name="content"/> is what the server's chat contract takes, text by default.</summary>
        public async Task<JObject> Send(string channelId, object content, object metadata = null)
        {
            var input = new JObject { ["channelId"] = channelId, ["content"] = Client.ToToken(content) };
            if (metadata != null) input["metadata"] = Client.ToToken(metadata);
            return (JObject)await Client.Request("sendMessage", input).Resume(Client.Scheduler);
        }

        /// <summary>Close every store and the membership watch. The client stays open.</summary>
        public void Close()
        {
            ChatLiveStore[] open;
            lock (stores)
            {
                closed = true;
                open = stores.ToArray();
            }
            foreach (var s in open) s.Close();
            watcher?.Close();
        }
    }
}
