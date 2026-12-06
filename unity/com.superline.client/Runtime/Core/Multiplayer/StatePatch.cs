// Patch application ported from Tickflare (https://github.com/Giamme/tickflare), src/patch.ts, by way of
// @super-line/plugin-multiplayer's src/patch.ts. MIT License, Copyright (c) 2026 Giamme; see THIRD_PARTY_NOTICES.md.
using Newtonsoft.Json.Linq;

namespace SuperLine.Multiplayer
{
    /// <summary>
    /// Applies a state patch: for each key a nested patch object, <c>[value]</c> to set, <c>[changes, length]</c> for an array
    /// patched by index, or <c>0</c> to delete.
    /// </summary>
    public static class StatePatch
    {
        /// <summary>The patched value; <paramref name="baseState"/> is left untouched.</summary>
        public static JToken Apply(JToken baseState, JToken patch)
        {
            var copy = baseState is JObject ? baseState.DeepClone() : new JObject();
            return ApplyInPlace(copy, patch);
        }

        static JToken ApplyInPlace(JToken target, JToken patch)
        {
            var obj = target as JObject ?? new JObject();
            if (!(patch is JObject p)) return obj;
            foreach (var prop in p.Properties())
            {
                if (prop.Name == "__proto__") continue;
                var change = prop.Value;
                if (change.Type == JTokenType.Integer && (long)change == 0) obj.Remove(prop.Name);
                else if (change is JArray arr)
                    obj[prop.Name] = arr.Count == 2 ? ApplyArray(obj[prop.Name], arr) : arr.Count > 0 ? arr[0].DeepClone() : JValue.CreateNull();
                else if (change is JObject) obj[prop.Name] = ApplyInPlace(obj[prop.Name] is JObject inner ? inner : new JObject(), change);
            }
            return obj;
        }

        static JArray ApplyArray(JToken baseArray, JArray patch)
        {
            var changes = patch[0] as JObject;
            var length = (int)patch[1];
            var output = new JArray();
            if (baseArray is JArray b)
                for (var i = 0; i < b.Count && i < length; i++) output.Add(b[i]);
            while (output.Count < length) output.Add(JValue.CreateNull());
            if (changes == null) return output;
            foreach (var prop in changes.Properties())
            {
                if (!IsIndex(prop.Name, out var index) || index >= length) continue;
                var change = prop.Value;
                if (change is JArray arr) output[index] = arr.Count == 2 ? ApplyArray(output[index], arr) : arr.Count > 0 ? arr[0].DeepClone() : JValue.CreateNull();
                else output[index] = ApplyInPlace(output[index] is JObject inner ? inner : new JObject(), change);
            }
            return output;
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
}
