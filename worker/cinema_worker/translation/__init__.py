"""Subtitle translation (T13, design L40).

Four engines behind one seam (`base.Translator`):

- `local` — Helsinki-NLP OPUS-MT models converted to CTranslate2 at image build
  time (CPU, int8, free and Apache-2.0), with a pivot through English when the
  direct pair is missing;
- `ollama` and `openai-compatible` — one chat-completions client, so a local
  Ollama server or any OpenAI-compatible API translates whole cues with the
  surrounding dialogue as context;
- `off` — no translation stage at all.

`cues` keeps the subtitle a subtitle: ids, timings, tags, dialogue dashes,
two-line wrapping and the guards around a bad model answer. `stage` is the
pipeline stage, `factory` maps `TRANSLATION_ENGINE` to an engine, and
`translate_tool` is the CLI.
"""

__all__: list[str] = []
