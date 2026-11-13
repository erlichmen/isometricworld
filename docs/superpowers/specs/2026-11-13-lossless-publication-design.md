# Lossless PNG publications

User requires no compression quality loss, trusts Oxipng without an added pixel-comparison pass, and permits optimizing in place. Optimize staged publication PNGs in place, preserving master artwork, render provenance and saved/publication state.

The current public AVIF encoder is lossy. New Prepare/Publish candidates therefore export PNG map tiles and full previews, with Oxipng -o4, single thread per process and the existing bounded export pool. Candidate source files remain untouched; no duplicate reduced files. Hash final optimized bytes. Downsampled pyramid levels, edge fading, bridge overlays and blurred opening placeholders retain their existing intended image transformations; PNG compression adds no loss. Tiny placeholders use PNG too. No numerical height data is altered.

Benchmark on tile93,-23: painted3082902→2342408bytes (24.02%,1.17s) at-o4 versus2327074bytes (24.52%,32.62s) with-o6/Zopfli. Raw448160→377537bytes (15.76%,0.97s) at-o4 versus376430bytes (16.01%,147.34s) with-o6/Zopfli. These measurements favor-o4 as the default. Comparison artifacts are ignored under data/editor/png-comparison; no decoded-pixel verification is needed/requested.

Allow PNG tiles/previews through the Worker/uploader; retain AVIF for already published releases and the separate legacy export flow. Viewer uses world.format and does not require AVIF support for PNG releases. Correct image MIME types throughout preview/development/page markup. Existing immutable release layout, signatures, integrity/source checks and private R2 activation behavior remain.

Only modify publishing/export/viewer integration, focused tests and documentation. Do not upload, deploy, regenerate paintings, delete source data or stop servers. First PNG publication requires the updated shared Worker allowlist deployed once; code changes alone do not change the existing production Worker. PNG storage/bandwidth will exceed lossy AVIF even after optimization.
