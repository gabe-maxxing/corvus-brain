import tiktoken, gzip, base64, zlib
enc={n:tiktoken.get_encoding(n) for n in ["o200k_base","cl100k_base"]}
# Optional tokenizer benchmark. Every sample describes the same fictional fixture.
S = {
    "English": "The builder finished the sample grid. The reviewer will check the colors.",
    "English terse": "Grid done. Review colors.",
    "Chinese": "网格完成。请检查颜色。",
    "Japanese": "格子が完成。色を確認。",
    "Arabic": "اكتملت الشبكة. راجع الألوان.",
    "Braille": "⠛⠗⠊⠙ ⠙⠕⠝⠑",
    "Numeric shorthand": "1.0 2.1",
}
eng=S["English"].encode()
S["gzip+base64 of English"]=base64.b64encode(gzip.compress(eng)).decode()
S["zlib+base85 of English"]=base64.b85encode(zlib.compress(eng,9)).decode()
for k,v in S.items():
    print(f"{k:26s} chars={len(v):4d}  o200k={len(enc['o200k_base'].encode(v)):3d}  cl100k={len(enc['cl100k_base'].encode(v)):3d}")
