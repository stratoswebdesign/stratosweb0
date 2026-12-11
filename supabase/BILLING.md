# Számlázz.hu a Portálban

A tulajdonos döntései (2026-12-11):

- A számlázási és pénzügyi adatokat **csak a kibocsátó saját fiókja látja**. A tulajdonos
  delegáltja sem, pedig a projektekhez egyébként a tulajdonos jogaival fér hozzá
  (`is_owner()`).
- **Több kibocsátóra tervezve.** Most a tulajdonos alanyi adómentes egyéni vállalkozása
  kerül bekötésre, később a másik admin cége és egy Kft. Mindegyik kibocsátónak saját Számla
  Agent kulcsa, ÁFA-státusza és gazdája (fiókja) van.
- A régi és a Számlázz.hu felületén kézzel kiállított számlák a **számlaszám-sorozatból**
  jönnek be. A fizetéseket a Számlázz.hu **fizetési értesítése (IPN)** jelzi.
- Az ügyfél a saját portálján látja a számláit PDF-fel és fizetési állapottal (2. fázis).
- Jarvis és a Claude-csatlakozó olvashat és számlát is kiállíthat. Kiállítani csak
  előnézet után, a tulajdonos igenjére tud (5. fázis).

| Fázis | Tartalom | Állapot |
| --- | --- | --- |
| 1. Alapok | kibocsátó, titkosított kulcs, számlák és befizetések beolvasása, IPN, beállítás-kártya | ez a fájl |
| 2. Szinkron | kifizetett számla → a projekt fizetési ütemterve; ügyfélportál PDF-fel | következik |
| 3. Dashboard | havi számlázás/befolyás, ügyfelenként, fizetési napok, legnagyobb ügyfelek | |
| 4. Kiállítás | számla, díjbekérő, sztornó, e-mail, befizetés rögzítése — előnézettel | |
| 5. Jarvis + csatlakozó | lekérdezés és kiállítás jóváhagyással | |

---

## 1. Mi készült az 1. fázisban

| Fájl | Mit csinál |
| --- | --- |
| `migrations/20261211000100_billing.sql` | táblák, hozzáférés, `billing_store_invoice()`, `billing_state()` |
| `checks/billing-rollback.sql` | visszavonás (csak a billing_* objektumok) |
| `netlify/functions/szamlazz-lib.mjs` | Számla Agent kliens, XML-olvasó, kulcs-titkosítás, sorozatbejárás |
| `netlify/functions/szamlazz.mjs` | `/api/szamlazz`: összekapcsolás, állapot, szinkron most, PDF |
| `netlify/functions/szamlazz-sync.mjs` | ütemezett, 5 percenként: beolvasás + napi újraolvasás |
| `netlify/functions/szamlazz-ipn.mjs` | `/api/szamlazz-ipn`: a Számlázz.hu fizetési értesítése |
| `portal/src/features/billing/BillingSettings.tsx` | Beállítások → Számlázz.hu kártya |
| `tests/portal-billing-db.spec.ts` | ki mit lát, valódi Postgresen (PGlite) |
| `tests/szamlazz.spec.ts` | kliens, bejárás, végpontok, IPN — a Számlázz.hu-t a teszt játssza |

### Táblák

- `billing_issuers` — kibocsátó: név, ÁFA-státusz (`aam` / `vat`), számlaszám-előtagok, első
  beolvasott év, `owner_id` (a gazdája; létrehozáskor a létrehozó, API-n át nem írható át).
- `billing_issuer_keys` — a Számla Agent kulcs **titkosítva** (AES-256-GCM,
  `BILLING_TOKEN_KEY`). Semmilyen API-szerep nem éri el, a tulajdonosé sem: csak a szerver.
- `billing_series` — meddig jutott a beolvasás előtagonként és évenként.
- `billing_invoices` + `billing_invoice_payments` — a számlák úgy, ahogy a Számlázz.hu-n
  legutóbb kiolvastuk őket, a jóváírásaikkal együtt. A `paid_on` az a nap, amikor a
  befizetések elérték a bruttó összeget.
- `billing_state(számla)` — állapot (`open` / `partial` / `paid` / `overdue` / `cancelled` /
  `settled` / `document`), a számlák számított oszlopaként (`select=*,billing_state`). Nem
  nézet: a Portálban nincs nézet, mert az alapból a tulajdonosa jogaival futna.

### Ki mit lát

Egy szabály dönt: `billing_mine(issuer)`. Igaz, ha a hívó **a kibocsátó saját fiókja**, és
még admin vagy super_admin. Ennek következményei:

- a delegált, a többi admin, a csapattag, az ügyfél és a névtelen látogató **semmit** nem lát;
- a számlákat API-n át senki nem írja, a tulajdonos sem: csak a szerver tölti fel őket a
  Számlázz.hu-ból (`billing_store_invoice`, böngészőből nem hívható);
- ha a gazdát lefokozzák, a hozzáférése megszűnik; visszaállítva visszajön;
- egy második kibocsátót csak a saját gazdája lát, a portál tulajdonosa sem.

A Claude-csatlakozó (`/api/mcp`) a tulajdonos saját tokenjével dolgozik, így ugyanez a
szabály érvényes rá: a tulajdonosnak megmutatja a számláit, másnak nem.

### Hogyan jönnek be a számlák

A Számla Agent API **nem tud listázni**: egy számlát csak a száma alapján lehet lekérni.
Ezért a szerver előtagonként és évenként sorban lekéri a számokat (`E-ABC-2025-1`, `-2`, …),
amíg a Számlázz.hu „ismeretlen számlaszám” választ nem ad (7-es hibakód). A számlaszámok
hézagmentesek, így ez minden számlát megtalál.

- **Első beolvasás:** futásonként (5 perc) annyi számla, amennyi kb. 22 másodpercbe belefér.
- **Lezárt év:** ha egy elmúlt évben nincs következő szám, az a sorozat le van zárva, és többé
  nem kérdezzük.
- **Folyó év:** a következő számot naponta egyszer kérdezzük meg. Azonnal is, ha a
  Beállításokban „Szinkron most”-ot nyomsz, vagy ha egy fizetési értesítés még nem látott
  számot említ.
- **Nyitott számlák:** a ki nem fizetett számlákat naponta egyszer újraolvassuk, arra az
  esetre, ha egy értesítés elveszett.
- **Hibák:** egy Számlázz.hu-hiba megállítja az adott futást, és nem próbálkozik újra egy
  ciklusban (a Számla Agent dokumentációja ezt kéri). A hiba a kártyán látszik, a következő
  ütemezett futás újra próbálja.

### A fizetési értesítés (IPN)

A Számlázz.hu akkor küldi, amikor egy számla fizetett összege változik. Az értesítés nincs
aláírva, ezért csak jelzésként kezeljük: a címben lévő titkos token mondja meg, melyik
kibocsátóé, a számlát pedig a szerver a kibocsátó kulcsával **újra lekéri a
Számlázz.hu-ról**. Magából az értesítésből semmit nem tárolunk. A fizetés dátuma a lekért
számla jóváírásaiból jön, ehhez nem kell külön bekapcsolni semmit.

### Feltevések, amiket az első valódi beolvasás igazol

- **Számlaszám-formátum:** a számlaszám `ELŐTAG-ÉV-SORSZÁM`. A dokumentáció példái mind
  ilyenek. Ha a te számaid másképp néznek ki, a kártya nem fogadja el a mintát; szólj, és
  átírom a bejárást.
- **Hibakód:** az ismeretlen számlaszám 7-es kódot ad. Ezt a dokumentáció lekérdezési oldala
  írja.
- **Díjbekérők:** csak akkor jönnek be, ha a saját előtagjukat is felveszed. A kártya
  létrehozáskor egy előtagot kér; többet egyelőre SQL-ből lehet megadni
  (`update billing_issuers set prefixes = '{E-ABC,D-ABC}' …`). A Portálban a 3. fázis
  hozza.

---

## 2. Élesítés — a tulajdonos lépései

**Sorrend: kulcs a Netlifyba → migráció → deploy → Számlázz.hu → Portál.**

1. **Titkosító kulcs.** Netlify → Site configuration → Environment variables → új változó:
   `BILLING_TOKEN_KEY`, scope: **Functions**. Értéke 32 véletlen bájt base64-ben. Így
   állíthatod elő a Terminalban:

   ```bash
   openssl rand -base64 32
   ```

   Ha ez a kulcs később megváltozik, a tárolt Agent-kulcsok nem nyithatók ki, és az IPN-cím
   is megváltozik: ilyenkor a Beállításokban újra össze kell kapcsolni, és az új IPN-címet
   kell beírni a Számlázz.hu-ban.
2. **Migráció.** Supabase SQL Editor: `supabase/migrations/20261211000100_billing.sql`.
   Újrafuttatható. Semmi meglévőhöz nem nyúl.
3. **Deploy.**
4. **Számla Agent kulcs.** Számlázz.hu → Beállítások → Számla Agent kulcsok → új kulcs.
   A kulcsot csak te másolod be a Portálba, senki más nem látja.
5. **Portál → Beállítások → Számlázz.hu.** Add meg a nevet, az ÁFA-státuszt (alanyi
   adómentes), az egyik számlaszámodat (ebből derül ki az előtag), az első évet és a kulcsot,
   majd: **Számlázz.hu összekapcsolása**. Ha a kulcs jó, a kártya „Összekapcsolva” lesz, és
   ha van ilyen, az első számlát azonnal beolvassa.
6. **IPN-cím.** A kártyán megjelenik a fizetési értesítés címe. Másold be a Számlázz.hu-ban:
   Fiók beállítások → Számlázás alapadatok → IPN URL.
7. **Ellenőrzés.** Néhány ütemezett futás után a kártyán nő a beolvasott számlák száma, és
   minden lezárt év mellett ✓ áll. Ha egy kifizetetlen számlát a Számlázz.hu-ban
   fizetettnek jelölsz, pár percen belül a Portálban is fizetett lesz.

### Visszavonás

`supabase/checks/billing-rollback.sql`. A számlák csak másolatok, a következő beolvasás
újra behozza őket. A titkosított kulcs is törlődik, azt újra meg kell adni.
