using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace SuperLine
{
    public enum RowChangeType { Insert, Update, Delete }

    public readonly struct RowChange
    {
        public readonly RowChangeType Type;
        public readonly string Id;
        /// <summary>The row after the change; null for a delete.</summary>
        public readonly JObject Row;
        public RowChange(RowChangeType type, string id, JObject row)
        {
            Type = type;
            Id = id;
            Row = row;
        }
    }

    /// <summary>
    /// The rows of one live query: the server's snapshot, then every change as it commits. Subscribes again after a
    /// reconnect and reports only what differs.
    /// </summary>
    public sealed class LiveRows
    {
        readonly SuperLineClient client;
        internal readonly string Name;
        internal readonly string Key;
        internal readonly CollectionQuery Query;
        internal readonly JObject Filter;
        internal readonly TaskCompletionSource<bool> ReadySource = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        internal int SubId;
        internal Dictionary<string, JObject> Map = new Dictionary<string, JObject>();
        internal List<JObject> Raced = new List<JObject>();
        internal bool Settled;
        volatile JObject[] view = Array.Empty<JObject>();

        internal LiveRows(SuperLineClient client, string name, string key, CollectionQuery query)
        {
            this.client = client;
            Name = name;
            Key = key;
            Query = query;
            Filter = query.Filter?.Json;
        }

        /// <summary>The current rows, ordered and trimmed as the query asks. The same list until a change.</summary>
        public IReadOnlyList<JObject> Rows => view;
        /// <summary>One call per row that entered, changed in or left <see cref="Rows"/>, the first snapshot included.</summary>
        public event Action<RowChange> Changed;
        /// <summary>Completes once the first snapshot is in <see cref="Rows"/>; faults with the server's refusal.</summary>
        public Task Ready => ReadySource.Task;
        public void Close() => client.CloseRows(this);

        /// <summary>Once after each group of <see cref="Changed"/> calls: one snapshot or one committed change.</summary>
        public event Action Updated;

        internal void Raise(List<RowChange> events)
        {
            foreach (var e in events) Changed?.Invoke(e);
            Updated?.Invoke();
        }

        string IdOf(JObject row) => row[Key]?.Type == JTokenType.String ? (string)row[Key] : null;

        /// <summary>Call holding the client's gate.</summary>
        internal void UpdateView(List<RowChange> events)
        {
            var left = view.ToDictionary(IdOf);
            var next = QueryEval.View(Map.Values, Query);
            var count = events.Count;
            foreach (var row in next)
            {
                var id = IdOf(row);
                if (!left.TryGetValue(id, out var was)) events.Add(new RowChange(RowChangeType.Insert, id, row));
                else if (!ReferenceEquals(was, row)) events.Add(new RowChange(RowChangeType.Update, id, row));
                left.Remove(id);
            }
            foreach (var id in left.Keys) events.Add(new RowChange(RowChangeType.Delete, id, null));
            if (events.Count > count) view = next;
        }

        internal void Seed(JToken snapshot, List<RowChange> events)
        {
            var next = new Dictionary<string, JObject>();
            foreach (var row in (snapshot as JArray ?? new JArray()).OfType<JObject>())
            {
                var id = IdOf(row);
                if (id != null) next[id] = row;
            }
            Map = next;
            if (Settled)
            {
                UpdateView(events);
                return;
            }
            Settled = true;
            var raced = Raced;
            Raced = new List<JObject>();
            foreach (var frame in raced) Apply(frame, null);
            UpdateView(events);
        }

        /// <summary>One <c>cchg</c> frame. A null <paramref name="events"/> changes the rows without updating the view.</summary>
        internal void Apply(JObject frame, List<RowChange> events)
        {
            var id = (string)frame["id"];
            var row = (string)frame["k"] == "delete" ? null : frame["d"] as JObject;
            bool changed;
            if (row != null && QueryEval.Matches(Filter, row))
            {
                Map[id] = row;
                changed = true;
            }
            else changed = Map.Remove(id);
            if (changed && events != null) UpdateView(events);
        }
    }

    public sealed class CollectionHandle
    {
        readonly SuperLineClient client;
        readonly string name;
        readonly string key;

        internal CollectionHandle(SuperLineClient client, string name, string key)
        {
            this.client = client;
            this.name = name;
            this.key = key;
        }

        public LiveRows Subscribe(CollectionQuery query = null) => client.OpenRows(name, key, query ?? new CollectionQuery());

        /// <summary>The rows a query matches now, with no live subscription left behind.</summary>
        public async Task<IReadOnlyList<JObject>> Query(CollectionQuery query = null)
        {
            var live = Subscribe(query);
            try
            {
                await live.ReadySource.Task.Resume(client.Scheduler);
                return live.Rows;
            }
            finally
            {
                live.Close();
            }
        }
    }

    public sealed partial class SuperLineClient
    {
        readonly Dictionary<int, LiveRows> rowSubs = new Dictionary<int, LiveRows>();
        readonly Dictionary<int, LiveRows> rowAckById = new Dictionary<int, LiveRows>();
        int nextSubId = 1;

        /// <summary>
        /// A row collection of the server's contract. <paramref name="key"/> names its primary-key field, which the
        /// contract declares and this client cannot read.
        /// </summary>
        public CollectionHandle Collection(string name, string key = "id") => new CollectionHandle(this, name, key);

        internal LiveRows OpenRows(string name, string key, CollectionQuery query)
        {
            var sub = new LiveRows(this, name, key, query);
            lock (gate)
            {
                if (closed)
                {
                    sub.Settled = true;
                    sub.ReadySource.TrySetException(new SuperLineError(ErrorCodes.Disconnected, "Client closed"));
                    return sub;
                }
                sub.SubId = nextSubId++;
                rowSubs[sub.SubId] = sub;
                if (conn != null && conn.Writable) SendRowSub(sub);
            }
            return sub;
        }

        /// <summary>Call holding <see cref="gate"/>.</summary>
        void SendRowSub(LiveRows sub)
        {
            var id = nextId++;
            rowAckById[id] = sub;
            SendFrame(new JObject { ["t"] = "csub", ["i"] = id, ["n"] = sub.Name, ["s"] = sub.SubId, ["q"] = sub.Query.ToJson() });
        }

        internal void CloseRows(LiveRows sub)
        {
            lock (gate)
            {
                if (!rowSubs.Remove(sub.SubId)) return;
                foreach (var id in rowAckById.Where(kv => kv.Value == sub).Select(kv => kv.Key).ToList()) rowAckById.Remove(id);
                SendFrame(new JObject { ["t"] = "cuns", ["n"] = sub.Name, ["s"] = sub.SubId });
            }
        }

        /// <summary>A <c>res</c> or <c>err</c> that answers a row subscribe. False when the id is not one.</summary>
        bool TakeRowAck(int id, JToken snapshot, SuperLineError refused)
        {
            LiveRows sub;
            var events = new List<RowChange>();
            bool first;
            lock (gate)
            {
                if (!rowAckById.TryGetValue(id, out sub)) return false;
                rowAckById.Remove(id);
                first = !sub.Settled;
                if (refused == null) sub.Seed(snapshot, events);
                else if (first)
                {
                    sub.Settled = true;
                    rowSubs.Remove(sub.SubId);
                }
            }
            if (refused == null)
            {
                if (events.Count > 0) Post(() => sub.Raise(events));
                if (first) sub.ReadySource.TrySetResult(true);
            }
            else if (first) sub.ReadySource.TrySetException(refused);
            else Fire(() => Error?.Invoke(refused, ClientErrorKind.Resubscribe), ClientErrorKind.Resubscribe);
            return true;
        }

        void RowChanged(JObject frame)
        {
            var name = (string)frame["n"];
            var raised = new List<(LiveRows, List<RowChange>)>();
            lock (gate)
                foreach (var sub in rowSubs.Values)
                {
                    if (sub.Name != name) continue;
                    if (!sub.Settled)
                    {
                        sub.Raced.Add(frame);
                        continue;
                    }
                    var events = new List<RowChange>();
                    sub.Apply(frame, events);
                    if (events.Count > 0) raised.Add((sub, events));
                }
            foreach (var (sub, events) in raised) Post(() => sub.Raise(events));
        }

        /// <summary>The client closed for good: no snapshot will come.</summary>
        void FailRows()
        {
            List<LiveRows> waiting;
            lock (gate)
            {
                waiting = rowSubs.Values.Where(s => !s.Settled).ToList();
                rowSubs.Clear();
                rowAckById.Clear();
            }
            foreach (var sub in waiting) sub.ReadySource.TrySetException(new SuperLineError(ErrorCodes.Disconnected, "Client closed"));
        }
    }
}
