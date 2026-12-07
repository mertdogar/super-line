using Newtonsoft.Json.Linq;

namespace SuperLine.Multiplayer
{
    /// <summary>
    /// Applies a state patch: for each key a nested patch object, <c>[value]</c> to set, <c>[changes, length]</c> for an array
    /// patched by index, or <c>0</c> to delete.
    /// </summary>
    public static class StatePatch
    {
        /// <summary>The patched value, as a new token; <paramref name="baseState"/> is left untouched.</summary>
        public static JToken Apply(JToken baseState, JToken patch) => StateNode.From(baseState).Apply(patch).Token();
    }
}
