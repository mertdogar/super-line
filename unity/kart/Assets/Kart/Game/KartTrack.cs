using UnityEngine;

namespace Kart
{
    /// <summary>
    /// The root of a track. Kart > Export Track writes every MeshCollider under it as the collision mesh, and its
    /// TrackSpawn, TrackGate and TrackProp markers in hierarchy order.
    /// </summary>
    public sealed class KartTrack : MonoBehaviour
    {
        [Tooltip("The track's name: the file is tracks/<name>.json.")]
        public string trackName = "oval";
    }
}
