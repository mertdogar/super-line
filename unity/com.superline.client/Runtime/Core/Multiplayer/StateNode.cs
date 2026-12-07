// Patch application (StateNode.Apply) ported from Tickflare (https://github.com/Giamme/tickflare), src/patch.ts, by way of
// @super-line/plugin-multiplayer's src/patch.ts. MIT License, Copyright (c) 2026 Giamme; see THIRD_PARTY_NOTICES.md.
using System;
using System.Collections.Generic;
using System.Globalization;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace SuperLine.Multiplayer
{
    /// <summary>
    /// A world state as an immutable JSON tree. A node has no parent, so a patched state shares every subtree the patch
    /// did not touch with its base: a JToken tree cannot, because a token belongs to one container. The client holds every
    /// state this way; it is public so a game can test its own state type and converters against it.
    /// </summary>
    public sealed class StateNode
    {
        static readonly string[] NoKeys = new string[0];
        static readonly StateNode[] NoItems = new StateNode[0];
        static readonly StateNode Null = new StateNode(JsonToken.Null, null);
        static readonly StateNode True = new StateNode(JsonToken.Boolean, true);
        static readonly StateNode False = new StateNode(JsonToken.Boolean, false);
        internal static readonly StateNode Empty = new StateNode(NoKeys, NoItems);

        /// <summary>StartObject, StartArray, or the token of a value.</summary>
        internal readonly JsonToken Kind;
        internal readonly object Value;
        internal readonly string[] Keys;
        internal readonly StateNode[] Items;
        JToken token;

        StateNode(JsonToken kind, object value)
        {
            Kind = kind;
            Value = value;
        }

        StateNode(string[] keys, StateNode[] items)
        {
            Kind = keys == null ? JsonToken.StartArray : JsonToken.StartObject;
            Keys = keys;
            Items = items;
        }

        bool IsObject => Kind == JsonToken.StartObject;

        /// <summary>The tree for a JSON value; the token is copied, not kept.</summary>
        public static StateNode From(JToken t)
        {
            if (t is JObject o)
            {
                var keys = new string[o.Count];
                var items = new StateNode[o.Count];
                var i = 0;
                foreach (var p in o.Properties())
                {
                    keys[i] = p.Name;
                    items[i++] = From(p.Value);
                }
                return new StateNode(keys, items);
            }
            if (t is JArray a)
            {
                var items = new StateNode[a.Count];
                for (var i = 0; i < items.Length; i++) items[i] = From(a[i]);
                return new StateNode(null, items);
            }
            var value = (t as JValue)?.Value;
            switch (t?.Type)
            {
                case JTokenType.Integer: return new StateNode(JsonToken.Integer, value);
                case JTokenType.Float: return new StateNode(JsonToken.Float, value);
                case JTokenType.String: return new StateNode(JsonToken.String, value);
                case JTokenType.Boolean: return (bool)value ? True : False;
                case JTokenType.Date: return new StateNode(JsonToken.Date, value);
                case JTokenType.Bytes: return new StateNode(JsonToken.Bytes, value);
                default: return value == null ? Null : new StateNode(JsonToken.String, Convert.ToString(value, CultureInfo.InvariantCulture));
            }
        }

        /// <summary>This subtree as a token with no parent, built once per node. Read-only: later frames hand out the same one.</summary>
        public JToken Token() => token ??= Build();

        JToken Build()
        {
            if (IsObject)
            {
                var o = new JObject();
                for (var i = 0; i < Keys.Length; i++) o.Add(Keys[i], Items[i].Build());
                return o;
            }
            if (Kind != JsonToken.StartArray) return Value == null ? JValue.CreateNull() : new JValue(Value);
            var a = new JArray();
            foreach (var item in Items) a.Add(item.Build());
            return a;
        }

        /// <summary>This state as <typeparamref name="T"/>, read through a <see cref="StateReader"/> as the client reads frames.</summary>
        public T To<T>(JsonSerializer json = null)
        {
            using (var reader = new StateReader(this)) return (json ?? SuperLineClient.DefaultJson()).Deserialize<T>(reader);
        }

        /// <summary>
        /// The patched state: for each key a nested patch object, <c>[value]</c> to set, <c>[changes, length]</c> for an array
        /// patched by index, or <c>0</c> to delete. Allocates along the patched paths only.
        /// </summary>
        public StateNode Apply(JToken patch)
        {
            var target = IsObject ? this : Empty;
            if (!(patch is JObject p) || p.Count == 0) return target;
            var keys = new List<string>(target.Keys.Length + p.Count);
            var items = new List<StateNode>(target.Keys.Length + p.Count);
            var seen = 0;
            for (var i = 0; i < target.Keys.Length; i++)
            {
                var key = target.Keys[i];
                var change = key == "__proto__" ? null : p[key];
                if (change != null) seen++;
                var next = change == null ? target.Items[i] : Changed(target.Items[i], change);
                if (next == null) continue;
                keys.Add(key);
                items.Add(next);
            }
            if (seen < p.Count)
            {
                var had = new HashSet<string>(target.Keys);
                foreach (var prop in p.Properties())
                {
                    if (prop.Name == "__proto__" || had.Contains(prop.Name)) continue;
                    var next = Changed(null, prop.Value);
                    if (next == null) continue;
                    keys.Add(prop.Name);
                    items.Add(next);
                }
            }
            return new StateNode(keys.ToArray(), items.ToArray());
        }

        /// <summary>A key's value after its change; null when the key is deleted, or was absent and the change says nothing.</summary>
        static StateNode Changed(StateNode old, JToken change)
        {
            if (change.Type == JTokenType.Integer && (long)change == 0) return null;
            if (change is JArray arr) return Set(old, arr);
            return change is JObject ? (old ?? Empty).Apply(change) : old;
        }

        static StateNode Set(StateNode old, JArray change) =>
            change.Count == 2 ? ApplyArray(old, change) : change.Count > 0 ? From(change[0]) : Null;

        static StateNode ApplyArray(StateNode old, JArray patch)
        {
            var length = (int)patch[1];
            var output = new StateNode[length];
            var from = old != null && old.Kind == JsonToken.StartArray ? old.Items : NoItems;
            for (var i = 0; i < length; i++) output[i] = i < from.Length ? from[i] : Null;
            if (patch[0] is JObject changes)
                foreach (var prop in changes.Properties())
                {
                    if (!IsIndex(prop.Name, out var index) || index >= length) continue;
                    output[index] = prop.Value is JArray arr ? Set(output[index], arr) : output[index].Apply(prop.Value);
                }
            return new StateNode(null, output);
        }

        static bool IsIndex(string key, out int index)
        {
            index = 0;
            if (key.Length == 0 || key.Length > 9 || (key.Length > 1 && key[0] == '0')) return false;
            foreach (var c in key)
                if (c < '0' || c > '9') return false;
            index = int.Parse(key);
            return true;
        }
    }

    /// <summary>
    /// Reads a world state for the serializer that builds your state type. A <c>JsonConverter</c> for a member your rules
    /// never change can call <see cref="TakeToken"/> to get that part without copying it.
    /// </summary>
    public sealed class StateReader : JsonReader
    {
        struct Level
        {
            public StateNode Node;
            public int Next;
            public bool Named;
        }

        readonly StateNode root;
        readonly Stack<Level> open = new Stack<Level>();
        StateNode current;
        bool started;

        internal StateReader(StateNode root) => this.root = root;

        public override bool Read()
        {
            if (!started)
            {
                started = true;
                Enter(root);
                return true;
            }
            if (open.Count == 0)
            {
                SetToken(JsonToken.None);
                return false;
            }
            var level = open.Pop();
            if (level.Next == level.Node.Items.Length)
            {
                current = null;
                SetToken(level.Node.Keys != null ? JsonToken.EndObject : JsonToken.EndArray);
                return true;
            }
            if (level.Node.Keys != null && !level.Named)
            {
                level.Named = true;
                open.Push(level);
                current = null;
                SetToken(JsonToken.PropertyName, level.Node.Keys[level.Next]);
                return true;
            }
            var node = level.Node.Items[level.Next++];
            level.Named = false;
            open.Push(level);
            Enter(node);
            return true;
        }

        void Enter(StateNode node)
        {
            current = node;
            if (node.Items != null) open.Push(new Level { Node = node });
            SetToken(node.Kind, node.Value);
        }

        /// <summary>
        /// The value the reader is on, as a token, leaving the reader at that value's end as a converter's <c>ReadJson</c>
        /// must. The token is shared by every state that holds this part unchanged: never change it.
        /// </summary>
        public JToken TakeToken()
        {
            if (current == null) throw new InvalidOperationException("The reader is not at the start of a value");
            var node = current;
            if (node.Items != null)
            {
                open.Pop();
                current = null;
                SetToken(node.Keys != null ? JsonToken.EndObject : JsonToken.EndArray);
            }
            return node.Token();
        }
    }
}
