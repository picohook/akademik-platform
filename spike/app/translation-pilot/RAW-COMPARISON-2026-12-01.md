# Ham Cloudflare yanıtı / adaptör çıktısı karşılaştırması

**Tarih:** 2026-12-01  
**Kapsam:** `passage-tr-03`, `passage-tr-04`, `passage-tr-05` — pilotta son cümlesi eksik görünen üç pasaj.

## Yöntem

`verify-raw.mjs`, her pasaj için:

1. Cloudflare `@cf/meta/m2m100-1.2b` API’sine doğrudan istek attı.
2. Aynı girdiyi `adapter.mjs` üzerinden gönderdi.
3. Ham `result.translated_text` ile kullanıcıya sunulan adaptör çıktısını **birebir** karşılaştırdı.
4. Yalnız uzunluk, eşitlik ve cümle sayısı yazdırdı; **kaynak veya çeviri metni loglanmadı**, genel içerik loglaması açılmadı.

## Sonuç

| Örnek | Ham HTTP | Ham karakter | Adaptör karakter | Birebir eşit | Ham cümle | Adaptör cümle | Kaynak cümle | Son cümle var mı? |
|---|---:|---:|---:|---|---:|---:|---:|---|
| passage-tr-03 | 200 | 94 | 94 | **true** | 1 | 1 | 2 | **hayır** |
| passage-tr-04 | 200 | 87 | 87 | **true** | 1 | 1 | 2 | **hayır** |
| passage-tr-05 | 200 | 77 | 77 | **true** | 1 | 1 | 2 | **hayır** |

Ham sağlayıcı yanıtı ile adaptör çıktısı üç örnekte de **aynı**. Adaptör yalnızca boşlukları `trim()` ediyor; cümle kesmiyor, birleştirmiyor veya yeniden yazmıyor. Eksik son cümleler **sağlayıcı çıktısında** oluşuyor.

## Sonuç

- Eksik cümleler adaptör kaynaklı **değil**.
- Bu, m2m100’ün cümle atlama davranışının gerçek bir kalite sorunu olduğunu doğrular.
- İçerik loglaması açılmadı; yalnız sayaç/eşitlik metrikleri kullanıldı.
- m2m100 production geliştirmesi bu noktada **durdu**; production’a bağlanmadı.
