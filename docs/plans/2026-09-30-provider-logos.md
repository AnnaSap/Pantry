# Provider logos in the orders tab

**Goal:** in a run's view (orders tab → a run), each chain's header is larger and shows the chain's logo.

## Design

- Logos are static files in `logos/<provider id>.png`, served by Vercel next to `index.html`
  (no build step). Each image is at most 96 px high (sharp at 36 px on 2×–3× screens) and has
  its white margins cropped.
- `providerBlock` gives its header the `cat head` class: 1.05rem bold, the logo on a white rounded
  chip (36 px high, up to 96 px wide, `object-fit: contain`) so dark logos show on the dark theme.
- A chain without a file just loses the image (`onerror="this.remove()"`), so a new chain needs no
  logo to work. Adding a chain: drop `logos/<id>.png` in.

## Sources (2026-09-30)

Chosen by the household: Rami Levy — English Wikipedia (`Rami_Levy_Hashikma_Marketing_logo.png`);
Tiv Taam — easy.co.il (`StaticLogo/9204164_1.jpg`); Shufersal — savey.co.il (`שופרסל-שירות-לקוחות.jpg`).
Yochananof, Osher Ad: the site's own icon / og:image. Hatzi Hinam, Keshet Teamim: the logo on Hebrew Wikipedia (the shops'
own icons are 16 px / behind Cloudflare). Victory: Google's favicon service for victory.co.il
(victoryonline.co.il is behind Cloudflare).
