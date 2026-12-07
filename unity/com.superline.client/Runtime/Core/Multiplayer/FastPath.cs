using System;
using System.Collections.Generic;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace SuperLine.Multiplayer
{
    /// <summary>One open fast path. <see cref="MaxBytes"/> is the largest message the other side accepts; null for no limit.</summary>
    public interface IFastPathLink
    {
        void Send(byte[] data);
        int? MaxBytes { get; }
        void Close();
    }

    /// <summary>What a provider tells the world about its link. Any thread may call these; <see cref="Down"/> at most once.</summary>
    public interface IFastPathHooks
    {
        void Up();
        void Message(byte[] data);
        void Down();
    }

    /// <summary>
    /// The client half of a fast-path provider. <c>signal</c> carries a payload to the server half and resolves its reply; call
    /// it as often as setup needs. Retrying after <see cref="IFastPathHooks.Down"/> is the world's job, not the provider's.
    /// </summary>
    public interface IFastPathClient
    {
        IFastPathLink Open(Func<JToken, Task<JToken>> signal, IFastPathHooks hooks);
    }

    internal static class FastPacket
    {
        /// <summary>The packet with as many of its oldest commands as fit in maxBytes; null if none fit.</summary>
        public static (byte[] data, int commands)? Encode(string epoch, long? ack, long? fast, IReadOnlyList<(long seq, JToken command)> commands, int? maxBytes)
        {
            byte[] Build(int count)
            {
                var o = new JObject { ["epoch"] = epoch };
                if (ack != null) o["ack"] = ack.Value;
                if (fast != null) o["fast"] = fast.Value;
                var list = new JArray();
                for (var i = 0; i < count; i++) list.Add(new JArray(commands[i].seq, commands[i].command));
                o["commands"] = list;
                return Encoding.UTF8.GetBytes(o.ToString(Formatting.None));
            }
            var max = maxBytes ?? int.MaxValue;
            var all = Build(commands.Count);
            if (all.Length <= max) return (all, commands.Count);
            (byte[] data, int commands)? fit = null;
            int lo = 0, hi = commands.Count - 1;
            while (lo <= hi)
            {
                var mid = (lo + hi) >> 1;
                var d = Build(mid);
                if (d.Length <= max)
                {
                    fit = (d, mid);
                    lo = mid + 1;
                }
                else hi = mid - 1;
            }
            return fit;
        }

        public static JObject DecodeFrame(byte[] data)
        {
            try
            {
                var o = (JObject)SuperLineClient.ParseJson(Encoding.UTF8.GetString(data));
                return o["n"]?.Type == JTokenType.Integer ? o : null;
            }
            catch
            {
                return null;
            }
        }
    }
}
