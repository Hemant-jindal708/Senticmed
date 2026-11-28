"""
Sentence embeddings for "Chat with your past" (semantic search over a user's journal).

Default model: sentence-transformers/all-MiniLM-L6-v2 (Apache-2.0, ~90 MB, 384 dimensions), loaded
with plain transformers (mean pooling + L2 normalisation, exactly what sentence-transformers does
for this model), so no extra dependency is needed. Vectors are unit length: cosine = dot product.
"""
import logging
import threading

import torch

log = logging.getLogger("sentimed.embed")


class Embedder:
    def __init__(self, model_id: str, device: str | None = None, batch_size: int = 32, max_tokens: int = 256):
        from transformers import AutoModel, AutoTokenizer

        if device is None:
            device = "cuda" if torch.cuda.is_available() else ("mps" if torch.backends.mps.is_available() else "cpu")
        self.model_id = model_id
        self.device = device
        self.batch_size = batch_size
        self.max_tokens = max_tokens
        self.tokenizer = AutoTokenizer.from_pretrained(model_id)
        self.model = AutoModel.from_pretrained(model_id).to(device).eval()
        self.dim = int(self.model.config.hidden_size)
        self._lock = threading.Lock()
        log.info("Embedding model loaded: %s on %s (%d dims)", model_id, device, self.dim)

    @torch.no_grad()
    def embed(self, texts: list[str]) -> list[list[float]]:
        out: list[list[float]] = []
        with self._lock:
            for i in range(0, len(texts), self.batch_size):
                batch = [t if t.strip() else " " for t in texts[i:i + self.batch_size]]
                enc = self.tokenizer(batch, padding=True, truncation=True, max_length=self.max_tokens,
                                     return_tensors="pt").to(self.device)
                hidden = self.model(**enc).last_hidden_state
                mask = enc["attention_mask"].unsqueeze(-1).float()
                pooled = (hidden * mask).sum(1) / mask.sum(1).clamp(min=1e-9)
                pooled = torch.nn.functional.normalize(pooled, p=2, dim=1)
                out.extend(pooled.cpu().tolist())
        return out
