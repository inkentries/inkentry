/// Trait every embedding backend must implement. Owned by `inkentry-embed` (so
/// that crate stays storage-free); re-exported here at the historical path.
pub use inkentry_embed::EmbeddingBackend;

/// Admission lane an embed request declares (interactive vs bulk). Owned by
/// `inkentry-embed` alongside the backend trait; re-exported here so server
/// handlers name one lane type regardless of the `embed-llama` feature.
pub use inkentry_embed::EmbedLane;

/// Stable provenance id for the native embedding model. Single source of truth
/// is `inkentry_embed::MODEL_ID`; re-exported here so server and CLI share it.
pub use inkentry_embed::MODEL_ID;

/// The embedding vector dimension produced by the default native model (F2LLM-v2-330M, 896-dim).
pub const EMBEDDING_DIM: usize = 896;

/// EXPERIMENTAL: the dimension the *code index* stores, set by
/// `INKENTRY_EXPERIMENT_CODE_DIM` (default [`EMBEDDING_DIM`]).
///
/// F2LLM-v2 is Matryoshka-trained, so its first `d` components, renormalised,
/// are a usable `d`-dim embedding. Setting the variable truncates every
/// vector at the code index's boundary (store and KNN query) and sizes the
/// `embeddings` vec0 column to match, so the index shrinks by 896/d. Nothing
/// else changes: the server still embeds at 896, and memory notes, snapshots
/// and anything crossing the wire stay full width.
///
/// An index records the dimension it was built at in its model stamp
/// ([`code_index_model_id`]), so opening it at a different one is the same
/// hard "re-index" error as a model change, never a silent mix.
///
/// This is a measurement switch for the bench (inkentry-bench `codeknown`),
/// not a supported setting. An unparseable or out-of-range value is ignored
/// with a warning, leaving the default.
pub fn code_index_dim() -> usize {
    static DIM: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *DIM.get_or_init(|| match std::env::var("INKENTRY_EXPERIMENT_CODE_DIM") {
        Err(_) => EMBEDDING_DIM,
        Ok(raw) => match raw.trim().parse::<usize>() {
            Ok(d) if (8..=EMBEDDING_DIM).contains(&d) => d,
            _ => {
                tracing::warn!(
                    "ignoring INKENTRY_EXPERIMENT_CODE_DIM={raw:?}: expected 8..={EMBEDDING_DIM}"
                );
                EMBEDDING_DIM
            }
        },
    })
}

/// The model id an index built at [`code_index_dim`] is stamped with:
/// `model_id` itself at full width, `<model_id>/mrl<d>` when truncated.
pub fn code_index_model_id(model_id: &str) -> String {
    match code_index_dim() {
        EMBEDDING_DIM => model_id.to_string(),
        d => format!("{model_id}/mrl{d}"),
    }
}

/// A vector as the code index stores and queries it: the first
/// [`code_index_dim`] components, L2-renormalised. Borrowed unchanged at full
/// width, or when the vector is already that short (a stored vector read
/// back, e.g. the MMR centroid).
pub fn to_code_index_vector(v: &[f32]) -> std::borrow::Cow<'_, [f32]> {
    truncate_renormalise(v, code_index_dim())
}

fn truncate_renormalise(v: &[f32], dim: usize) -> std::borrow::Cow<'_, [f32]> {
    if v.len() <= dim {
        return std::borrow::Cow::Borrowed(v);
    }
    let head = &v[..dim];
    let norm = head.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm == 0.0 {
        return std::borrow::Cow::Owned(head.to_vec());
    }
    std::borrow::Cow::Owned(head.iter().map(|x| x / norm).collect())
}

/// Precision tag carried alongside a client-pushed memory vector. Memory
/// vectors cross to a shared server, so they are ALWAYS full-precision fp32,
/// never the int8 quantisation used for the local code index. The accept side
/// rejects any other precision, so nothing else is ever sent.
pub const PUSHED_VECTOR_PRECISION: &str = "fp32";

/// The `vector_model` tag a vector-accepting server validates for exact string
/// equality: the model *family* portion of [`MODEL_ID`] (`"F2LLM-v2-330M@896"`)
/// with the `@<dim>` suffix stripped. The dimension travels as the vector's own
/// length, checked separately, so carrying it in the tag as well would make two
/// peers whose model constants differ only in suffix formatting disagree about
/// an identical vector.
///
/// Both sides of the contract call this, so the push side and the accept side
/// cannot drift into two spellings of the same model.
pub fn pushed_vector_model_tag() -> &'static str {
    MODEL_ID.split('@').next().unwrap_or(MODEL_ID)
}

/// Serialise a float vector to raw little-endian f32 bytes for a sqlite-vec
/// `float[N]` column. Used for the full-precision memory-note vector table
/// (`note_embeddings`, `FLOAT[896]`).
pub fn vec_to_blob(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|f| f.to_le_bytes()).collect()
}

/// Quantise an L2-normalised float vector to `int8` bytes for a sqlite-vec
/// `int8[N]` column. F2LLM vectors are unit vectors, so each component maps to
/// `round(x * 127)` clamped to `[-127, 127]` — 4× smaller than f32, and since
/// the scaling is uniform L2 ranking is preserved (callers rescale by
/// `INT8_SCALE`). Used only for the chunk/snapshot tables (`embeddings`,
/// `snapshot_embeddings`).
pub fn vec_to_int8_blob(v: &[f32]) -> Vec<u8> {
    v.iter()
        .map(|&x| ((x * 127.0).round().clamp(-127.0, 127.0) as i8) as u8)
        .collect()
}

/// Factor by which a sqlite-vec `int8` L2 distance exceeds the equivalent f32
/// distance, given the `* 127` quantisation in [`vec_to_int8_blob`]. Divide raw
/// int8 distances by this to keep them on the same scale as the old f32 index.
pub const INT8_SCALE: f32 = 127.0;

/// Deserialise raw little-endian bytes back to a float vector.
pub fn blob_to_vec(b: &[u8]) -> Vec<f32> {
    b.as_chunks::<4>()
        .0
        .iter()
        .map(|&chunk| f32::from_le_bytes(chunk))
        .collect()
}

/// Dequantise an `int8[N]` blob (as stored in the `embeddings` table by
/// [`vec_to_int8_blob`]) back to a float vector, rescaled by `1/127`. Cosine
/// similarity is scale-invariant, so this is exact enough to reuse a stored
/// primary vector as an MMR centroid without a fresh embed.
pub fn int8_blob_to_vec(b: &[u8]) -> Vec<f32> {
    b.iter().map(|&x| (x as i8) as f32 / INT8_SCALE).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncation_keeps_the_prefix_and_renormalises() {
        let v: Vec<f32> = (1..=8).map(|x| x as f32).collect();
        let t = truncate_renormalise(&v, 4);
        let norm = (1.0f32 + 4.0 + 9.0 + 16.0).sqrt();
        assert_eq!(t.len(), 4);
        for (i, x) in t.iter().enumerate() {
            assert!((x - (i as f32 + 1.0) / norm).abs() < 1e-6);
        }
        let n: f32 = t.iter().map(|x| x * x).sum();
        assert!(
            (n - 1.0).abs() < 1e-6,
            "a truncated vector must be a unit vector again"
        );
    }

    #[test]
    fn a_vector_at_or_below_the_width_is_borrowed_unchanged() {
        let v = vec![0.6f32, 0.8];
        assert!(matches!(
            truncate_renormalise(&v, 2),
            std::borrow::Cow::Borrowed(_)
        ));
        assert!(matches!(
            truncate_renormalise(&v, 4),
            std::borrow::Cow::Borrowed(_)
        ));
    }

    #[test]
    fn an_all_zero_prefix_does_not_divide_by_zero() {
        let v = vec![0.0f32, 0.0, 1.0];
        assert_eq!(&*truncate_renormalise(&v, 2), &[0.0, 0.0]);
    }

    #[test]
    fn the_default_width_is_the_model_width() {
        // The variable is unset under `cargo test`; this pins the default so a
        // stray change cannot silently shrink every index.
        if std::env::var_os("INKENTRY_EXPERIMENT_CODE_DIM").is_none() {
            assert_eq!(code_index_dim(), EMBEDDING_DIM);
            assert_eq!(code_index_model_id(MODEL_ID), MODEL_ID);
        }
    }
}
