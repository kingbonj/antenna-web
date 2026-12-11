# MIDI file parser

`parse.mjs` derives from `lib/midi-parser.js` in [midi-file 1.2.4](https://github.com/carter-thaxton/midi-file/tree/f97a02956bdf09b2b72b9f900a82393973681f02). Antenna adapts it to an ES module, checks input bounds and MIDI variable-length values, and stops each track at its end marker. The accompanying [MIT licence](LICENSE.md) covers the parser.
