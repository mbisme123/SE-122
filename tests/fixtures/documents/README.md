# Offline document extraction fixtures

The synthetic PDFs are deterministic and use only Node.js standard APIs. Regenerate them from the repository root with:

```text
node tests/fixtures/documents/generate.mjs
```

`empty_protected.pdf` is not generated. It is copied from Mozilla PDF.js tag `v6.3.289`, path `test/pdfs/empty_protected.pdf`, blob `60501924d34753738a2db8b41ce81a71fe7975f4`:

```text
https://github.com/mozilla/pdf.js/blob/v6.3.289/test/pdfs/empty_protected.pdf
```

That upstream fixture is covered by the PDF.js Apache-2.0 license. The repository license text is available at `node_modules/pdfjs-dist/LICENSE` after dependency installation. Normal tests read only these committed files and never run the generator or download data.

| Fixture                     |  Bytes | SHA-256                                                            |
| --------------------------- | -----: | ------------------------------------------------------------------ |
| `empty_protected.pdf`       |  5,605 | `69556af04215faec7da3e93e823c64f1b74679e52fd10379176f0e0462dd4b6c` |
| `external-action.pdf`       |    712 | `78a3bf14ce136b0ab219cf156b99026c170d5c23e057bcf1fbbd976cfebcf166` |
| `mixed-blank-text.pdf`      |    811 | `6f8d419c6ca62d777c21e11521bd43eeceb50c5d60d45eeb5d6888c6eb62eab5` |
| `no-text.pdf`               |    764 | `8b70e68094982a9e5344f7c8a15dfeb08631cb6d8cd2b56f1744ec48cecdd5ec` |
| `two-hundred-one-pages.pdf` | 54,288 | `be93d36225b794a804621b4627b7c36f13f91f05a767c53ae6bb8884dc319168` |
| `two-hundred-pages.pdf`     | 54,018 | `002cfd911138391d82014270e91897fed15666b6c3ab7b556d0077f6415fe57c` |
| `two-page-text.pdf`         |  2,050 | `8b7657e050514b199452d2b80df232aa034a166aef9b2faa90c0c21a318e4d41` |
