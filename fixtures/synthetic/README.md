# Synthetic fixtures

**No real data is allowed here.** No real customer names, prices, emails, phone numbers, orders, or documents. Everything in this folder is invented. Real data is gated by spec section 17.2 and is not permitted in this build.

## Cases
| File | Hard case |
|---|---|
| `multi-supplier.eml` | one email, three suppliers |
| `amendment.eml` | replaces an earlier price |
| `mid-validity-change.eml` | price changes inside the validity period |
| `pdf-attachment.eml` + `price-sheet.pdf` | prices only in an attached PDF |
| `screenshot.png` | screenshot (a grey placeholder image; see below) |
| `mixed-language.eml` | English, Bahasa Malaysia and Mandarin, encoded subject |
| `prices.xlsx`, `pasted.txt` | spreadsheet and pasted text |
| `order-confirmation.eml` | order confirmation (quote id `11111111-1111-4111-8111-111111111111`) |

`<file>.expected.json` (`.order.json` for order confirmation) is what a correct extraction returns, with locations. The test stub replays it. It is **not** a labelled test set: the spec 11.3 set (200+ real examples, labelled by someone other than the builder) does not exist yet and goes in `fixtures/labelled/`.

`screenshot.png` is a placeholder image, so its expected output only exercises the pipeline. It does not show that the model reads real screenshots.

Binary files come from `node fixtures/synthetic/generate.ts`.
