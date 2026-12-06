using System.Collections.Generic;

namespace Kart
{
    /// <summary>The kart world's state as examples/game-kart sends it (src/world.ts).</summary>
    public sealed class KartState
    {
        public string World { get; set; }
        /// <summary>SHA-256 of the track file.</summary>
        public string Track { get; set; }
        public int Laps { get; set; }
        /// <summary>Each player's seat number by user id: the key of their kart and their grid spot.</summary>
        public Dictionary<string, int> Seats { get; set; } = new Dictionary<string, int>();
        /// <summary>By seat number.</summary>
        public Dictionary<string, KartEntry> Karts { get; set; } = new Dictionary<string, KartEntry>();
        /// <summary>One body code per crate.</summary>
        public List<string> Props { get; set; } = new List<string>();

        public KartEntry KartOf(string player) =>
            player != null && Seats.TryGetValue(player, out var seat) && Karts.TryGetValue(seat.ToString(), out var k) ? k : null;
    }

    public sealed class KartEntry
    {
        public string Name { get; set; }
        public Drive Input { get; set; } = new Drive();
        /// <summary>Index of the checkpoint the kart must cross next; 0 is the start and finish line.</summary>
        public int Next { get; set; }
        /// <summary>0 before the kart first crosses the start line, then the lap it is on.</summary>
        public int Lap { get; set; }
        /// <summary>Finishing position, 0 while racing.</summary>
        public int Place { get; set; }
        public string Body { get; set; }
    }

    /// <summary>The world's only command, and a kart's input. Steer +1 turns right.</summary>
    public sealed class Drive
    {
        public double Steer { get; set; }
        public double Throttle { get; set; }
        public double Brake { get; set; }
    }
}
