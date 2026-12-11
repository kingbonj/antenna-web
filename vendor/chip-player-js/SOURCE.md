# Chip Player JS decoder

These are the unmodified Emscripten decoder files from the GPLv3 Chip Player JS build. The accompanying licence is in `LICENSE`.

- `chip-core.js` is the `chip-core.js` source from the [published source map](https://chiptune.app/static/js/chip-core.73af.chunk.js.map), SHA-256 `4794495b491e54cdb5cf91d9c8987c0d2ba0510bdbf994c70ef042498e01d892`.
- `chip-core.wasm` is the matching [compiled decoder](https://chiptune.app/static/js/chip-core.a3a9.wasm), SHA-256 `78f57fcecb4bd3b0388a45b36ed736be6c0c30081439a55683e859833dc423b8`.
- The [Chip Player JS source checkout](https://github.com/mmontag/chip-player-js/tree/895acfddf26298efe7218170aff67d0238239a2c) includes the decoder build script and links to its upstream libraries. The build instructions describe the bundled Game Music Emu, libxmp, libvgm, libsidplayfp and Farbrausch components, among others.
