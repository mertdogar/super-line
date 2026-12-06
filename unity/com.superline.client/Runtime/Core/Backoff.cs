using System;

namespace SuperLine
{
    public static class Backoff
    {
        [ThreadStatic] static Random random;

        /// <summary>Exponential backoff with full jitter: a random delay in [raw/2, raw], raw = min(maxMs, baseMs * factor^attempt).</summary>
        public static double Delay(int attempt, double baseMs, double maxMs, double factor)
        {
            random ??= new Random();
            var raw = Math.Min(maxMs, baseMs * Math.Pow(factor, attempt));
            return raw / 2 + random.NextDouble() * (raw / 2);
        }
    }
}
