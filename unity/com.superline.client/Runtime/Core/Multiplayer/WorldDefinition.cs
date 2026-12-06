using System;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace SuperLine.Multiplayer
{
    public sealed class PlayerContext
    {
        public string Player { get; internal set; }
        public long Tick { get; internal set; }
        /// <summary>Always true on the client: these rules only ever predict.</summary>
        public bool Predicting => true;
    }

    public sealed class TickContext
    {
        public long Tick { get; internal set; }
        /// <summary>Seconds per tick.</summary>
        public double Dt { get; internal set; }
        public bool Predicting => true;
    }

    /// <summary>
    /// A world as the client knows it. Every member is optional; override what your game uses.
    /// <list type="bullet">
    /// <item><see cref="OnCommand"/> and <see cref="Step"/> are the prediction rules: a C# mirror of the server world's
    /// <c>onCommand</c> and <c>predict ?? onTick</c>. Never authoritative; a disagreement costs a visible correction.
    /// Without <see cref="OnCommand"/> the client does not predict, and draws its own player from frames.</item>
    /// <item><see cref="IsFast"/> mirrors the world's <c>fast(command)</c>.</item>
    /// <item><see cref="TryEntity"/> and <see cref="Lerp"/> mirror <c>entity</c> and <c>lerp</c>, for drawing.</item>
    /// </list>
    /// The rules run on copies; they must not keep references to the state they are given.
    /// </summary>
    public abstract class WorldDefinition<TState, TCommand, TEntity>
    {
        internal readonly bool HasCommand;
        internal readonly bool HasStep;
        internal readonly bool HasEntity;
        internal readonly bool HasLerp;

        protected WorldDefinition()
        {
            var type = GetType();
            bool Overrides(string name) => type.GetMethod(name)?.DeclaringType != typeof(WorldDefinition<TState, TCommand, TEntity>);
            HasCommand = Overrides(nameof(OnCommand));
            HasStep = Overrides(nameof(Step));
            HasEntity = Overrides(nameof(TryEntity));
            HasLerp = Overrides(nameof(Lerp));
        }

        public virtual void OnCommand(TState state, TCommand command, PlayerContext ctx) { }
        public virtual void Step(TState state, TickContext ctx) { }
        public virtual bool IsFast(TCommand command) => false;
        public virtual bool TryEntity(TState state, string id, out TEntity entity)
        {
            entity = default;
            return false;
        }
        public virtual TEntity Lerp(TEntity from, TEntity to, float alpha) => to;

        /// <summary>A deep copy of a state. Default: a JSON round trip. Override with a hand-written copy to save allocations.</summary>
        public virtual TState Clone(TState state, JsonSerializer json) => JToken.FromObject(state, json).ToObject<TState>(json);
    }

    /// <summary>A world with no entity drawing.</summary>
    public abstract class WorldDefinition<TState, TCommand> : WorldDefinition<TState, TCommand, object> { }

    /// <summary>A world read as raw JSON, with no rules: no prediction, no drawing.</summary>
    public sealed class JsonWorld : WorldDefinition<JToken, JToken> { }
}
