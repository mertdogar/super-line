using UnityEngine;

namespace SuperLine.Unity
{
    /// <summary>Keeps the session token in PlayerPrefs under <c>key</c>, so a restarted game signs back in.</summary>
    public sealed class PlayerPrefsTokenStorage : ITokenStorage
    {
        readonly string key;

        public PlayerPrefsTokenStorage(string key = "superline.token") => this.key = key;

        public string Get() => PlayerPrefs.HasKey(key) ? PlayerPrefs.GetString(key) : null;

        public void Set(string token)
        {
            if (token == null) PlayerPrefs.DeleteKey(key);
            else PlayerPrefs.SetString(key, token);
            PlayerPrefs.Save();
        }
    }
}
