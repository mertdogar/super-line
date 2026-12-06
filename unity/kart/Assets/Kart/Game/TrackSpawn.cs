using UnityEngine;

namespace Kart
{
    /// <summary>A grid spot: the nth kart to join takes the first free one, in hierarchy order. Faces its +z.</summary>
    public sealed class TrackSpawn : MonoBehaviour
    {
        void OnDrawGizmos()
        {
            Gizmos.color = Color.green;
            Gizmos.matrix = transform.localToWorldMatrix;
            Gizmos.DrawWireCube(Vector3.zero, new Vector3(1.2f, 0.5f, 1.8f));
        }
    }
}
