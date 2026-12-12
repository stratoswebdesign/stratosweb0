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
| 1. Alapok | kibocsátó, titkosított kulcs, számlák és befizetések beolvasása, IPN, beállítás-kártya | kész (1. pont) |
| 2. Szinkron | kifizetett számla → a projekt fizetési ütemterve; ügyfélportál PDF-fel | kész (3. pont) |
| 3. Dashboard | havi számlázás/befolyás, ügyfelenként, fizetési napok, legnagyobb ügyfelek | kész (4. pont) |
| 4. Kiállítás | számla, díjbekérő, sztornó, e-mail, befizetés rögzítése — előnézettel | kész (5. pont) |
| 5. Jarvis + csatlakozó | lekérdezés és kiállítás jóváhagyással | |

**Sorrend (tulajdonosi kérés, 2026-12-11):** a 4. fázis előtt jön a Portál arculati
frissítése, hogy a Portál a nyilvános oldal arculatát kövesse. Ez nem a számlázás része,
de az új képernyőket (Számlázás, csatoló ablak, ügyfélportál számlái) is érinti.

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
- **Díjbekérők:** csak akkor jönnek be, ha a saját előtagjukat is felveszed: Beállítások →
  Számlázz.hu → **További sorozat** (másolj be egy számot a sorozatból). Ugyanitt lehet egy
  sorozat olvasását leállítani; a már beolvasott számlák megmaradnak.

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
2. **Migráció.** Supabase SQL Editor, ebben a sorrendben:
   `supabase/migrations/20261211000100_billing.sql`,
   `supabase/migrations/20261212000100_billing_projects.sql`, majd
   `supabase/migrations/20261213000100_billing_issue.sql`. Mind újrafuttatható. Az első semmi
   meglévőhöz nem nyúl; a második a befizetések táblájához ad egy oszlopot és egy új eredetet
   (`szamlazz`), a meglévő sorokat nem változtatja; a harmadik egy új táblát hoz létre
   (`billing_drafts`), máshoz nem nyúl.
3. **Deploy.**
4. **Számla Agent kulcs.** Számlázz.hu → **Vezérlőpult** (bal felső számla ikon) → az oldal
   alján, a felhasználók alatt: **Számla Agent kulcsok** → a blokk jobb oldalán a kulcs ikon.
   Csak fiókgazda vagy adminisztrátor látja (tudastar.szamlazz.hu/gyik/kulcs).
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

8. **Számla csatolása projekthez.** Projekt → Fizetési ütemterv → a részlet mellett
   **Számla**. Lásd a 3. pontot.

### Visszavonás

Előbb `supabase/checks/billing-issue-rollback.sql` (a 4. fázis: a vázlatok törlődnek; a már
kiállított számlákhoz nem nyúl, azok a Számlázz.hu-ban és a naplóban megmaradnak), utána
`supabase/checks/billing-projects-rollback.sql` (a 2. fázis: a csatolások és a
Számlázz.hu-ból átvett befizetések törlődnek, a kézzel rögzítettek maradnak), utána
`supabase/checks/billing-rollback.sql`. A számlák csak másolatok, a következő beolvasás
újra behozza őket. A titkosított kulcs is törlődik, azt újra meg kell adni.

---

## 3. A 2. fázis: a számlák és a projektek

| Fájl | Mit csinál |
| --- | --- |
| `migrations/20261212000100_billing_projects.sql` | csatolás, tükrözés a fizetési ütemtervbe, `client_portal_invoices()` |
| `checks/billing-projects-rollback.sql` | a 2. fázis visszavonása |
| `netlify/functions/szamlazz.mjs` | a `pdf` művelet az ügyfélnek is, a saját projektje számlájára |
| `netlify/functions/szamlazz-sync.mjs` | naponta: az előre dátumozott befizetés a napján kerül át |
| `portal/src/features/billing/ProjectInvoices.tsx` | a csatolt számla sora és a csatoló ablak |
| `portal/src/features/payments/PaymentSchedule.tsx` | **Számla** gomb a részleteknél |
| `portal/src/features/client/ClientApp.tsx` | „Számlák” a projekt alatt az ügyfélportálon |

### Mi megy át, és mi nem

A számlázási napló továbbra is csak a kibocsátó fiókjáé. Ami átmegy, az pontosan az, amit a
többiek eddig is láttak: **egy befizetés egy részleten**.

- **Csatolás.** Csak az csatolhat, aki a kibocsátó gazdája **és** a projekteket is látja
  (tulajdonos). Egy számla egy projekthez és — ha kell — annak egy részletéhez köthető.
  Díjbekérő és sztornó nem csatolható (a díjbekérő befizetése a belőle kiállított számlán
  újra megjelenik, kétszer számolnánk). Részlethez csak a projekt pénznemével egyező számla
  köthető. Impact-projekthez semmi.
- **Tükrözés.** A részlethez kötött számla jóváírásai befizetésként megjelennek a fizetési
  ütemtervben, a beérkezés napjával, „Számlázz.hu · számlaszám” megjegyzéssel. A részlet
  „számlázva” lesz a számla keltével. Innentől a projekt fizetési állapota magától követi
  a Számlázz.hu-t: részfizetés, teljes fizetés, sztornó (a sztornózott számla befizetései
  kikerülnek).
- **Nem szerkeszthető itt.** A tükrözött befizetést a Portálban senki nem írja át és nem
  törli, a tulajdonos sem: a Számlázz.hu-ban kell módosítani, és perceken belül követi.
  Ha rossz helyre került, a számlát kell leválasztani. Egy részlet, amelyen tükrözött
  befizetés van, addig nem törölhető, amíg a számlája csatolva van.
- **A delegált és a csapat** ugyanazt látja, mint bármely más befizetésnél: összeg, nap,
  megjegyzés (benne a számlaszám). A számlát, a vevőt, a tételeket nem.
- **Csak projekthez kötve** (részlet nélkül): az ügyfél látja a számlát, de befizetés nem
  kerül az ütemtervbe. Ez való például más pénznemű számlához.

### Az ügyfél

Az ügyfélportál „Projektjeim” oldalán, a projekt alatt: **Számlák** — számlaszám, kelt,
fizetési határidő vagy a fizetés napja, bruttó összeg, állapot (Fizetésre vár / Részben
fizetve / Fizetve / Lejárt / Sztornózva) és **PDF**. A sztornó számla az eredetijével
együtt megjelenik.

- Az ügyfél csak a **jelenleg hozzá rendelt projektek** számláit látja
  (`client_has_project`). Visszavont hozzáférés után semmit.
- A PDF-et a szerver kéri le a Számlázz.hu-ról a kibocsátó kulcsával, **miután** az ügyfél
  saját munkamenetével megkérdezte az adatbázist, hogy az a számla az övé-e. A kulcs és a
  napló többi része nem jut el a böngészőig.
- Egy számla elrejthető az ügyfél elől a szem ikonnal (a befizetése ettől még az
  ütemtervben marad).

### Párosítási javaslatok

Sok régi számlát egyenként csatolni lassú, ezért a **Számlázás** oldal tetején megjelenik a
„Párosítási javaslatok" panel, amíg van mit javasolni (`portal/src/lib/billingMatch.ts`,
`portal/src/features/billing/LinkSuggestions.tsx`, tesztek: `tests/billing-match.spec.ts`).
**Csak javasol, magától semmit nem csatol** — minden csatolás a tulajdonos igenje, mert a csatolt
számlát az ügyfél látja, a befizetését pedig a csapat.

- **Kié a számla.** Az ügyfeleknél (organizations) nincs adószám, ezért: (1) *adószám* — ugyanezzel
  a vevő-adószámmal már van számla csatolva az ügyfél egy projektjéhez; (2) *név* — a vevő neve és
  az ügyfél neve megegyezik kis-nagybetű, ékezet, írásjel és cégforma (Kft., Bt., e.v. …) nélkül;
  (3) *hasonló név* — az egyik név a másik néhány szóval kiegészítve. Ha két ügyfél is illik,
  nincs javaslat.
- **Melyik részlet.** Az ügyfél projektjeinek (nem Impact, nem kukában lévő, azonos pénznemű)
  olyan részlete, amelyen még nincs számla, és az összege **pontosan** a számla bruttója.
- **Biztos / Ellenőrizd.** „Biztos": az ügyfél adószám vagy név alapján ismert, és egy számlához
  egy részlet illik. Minden más „Ellenőrizd": hasonló név, több azonos összegű számla és részlet
  (dátum szerint párosítva), vagy ismeretlen vevő, akinek az összege egyszer fordul elő a szabad
  számlák között és egyszer a teljes ütemtervben.
- **Kézzel már rögzített befizetés.** Ha a részleten van kézi befizetés, a számla **csak a
  projekthez** kerül (az ügyfél látja, de a befizetés nem tükröződik), így ugyanaz a pénz nem
  szerepel kétszer. Ha a tükrözést akarod, töröld a kézi befizetést, és csatold a részlethez a
  projekt fizetési ütemtervénél.
- **„Biztosak csatolása (n)"** egy megerősítő ablak után egyszerre csatolja a biztos párokat; az
  ablak megmondja, hány megy részlethez, hány csak projekthez, és hogy az ügyfelek mostantól
  látják őket. Hiba esetén megáll, és megmondja, melyik számlánál.
- **„Nem ez"** elrejti a javaslatot — ezt csak a böngésző jegyzi meg (localStorage), adatbázisba
  nem kerül.
- Adatbázis-változás nincs: a panel a meglévő csatolást használja, ugyanazokkal a szabályokkal
  (`billing_invoice_link_rules`).

### Amit érdemes tudni

- A csatolás **kézi**: a Portál nem találgat vevőnév alapján. A csatoló ablak előre teszi
  azt a szabad számlát, amelynek az összege megegyezik a részletével.
- Az ügyfél a csatolás pillanatától látja a számlát. Értesítő e-mail erről nem megy.
- Előre dátumozott jóváírás a napján kerül az ütemtervbe (ott egy befizetés nem lehet
  jövőbeli).

---

## 4. A 3. fázis: a Számlázás oldal

Új oldal a menüben: **Számlázás** (`/billing`). Adatbázis-változás nincs benne, csak deploy
kell hozzá.

| Fájl | Mit csinál |
| --- | --- |
| `portal/src/pages/billing.tsx` | az oldal |
| `portal/src/lib/billingStats.ts` | a számítások (import nélkül, külön tesztelve) |
| `portal/src/lib/billing.ts` | `useBillingLedger()` — a számlák betöltése; `useHasIssuer()` — a menüpont |
| `portal/src/components/charts.tsx` | `Columns` — oszlopdiagram egy vagy két adatsorral |
| `tests/billing-stats.spec.ts` | a számítások tesztjei |
| `scripts/portal-billing-check.mjs` | renderelt ellenőrzés próbaadatokkal (`npm run check:billing:ui`) |

### Ki látja

A menüpont csak annak jelenik meg, akinek van saját kibocsátója. Az oldalt bármely admin
megnyithatja a címéről, de az adatbázis mindenkinek csak a saját kibocsátója számláit adja
ki: a delegált és a többi admin üres magyarázó oldalt lát, számlát nem.

### Mi van rajta

- **Fő számok:** az évben számlázott összeg (a tavalyi azonos időszakhoz mérve), az évben
  befolyt összeg, a most kifizetetlen és a most lejárt összeg, az átlagos fizetési idő.
- **Havonta:** oszlopdiagram és táblázat — melyik hónapban mennyit számláztál, és mennyi
  folyt be. Egy hónapra kattintva lent a hónap számlái jelennek meg.
- **Ügyfelek:** rangsor a számlázott összeg szerint, részaránnyal, átlagos fizetési idővel,
  a késve fizetett számlák számával és azzal, hogy most mennyivel tartozik. Egy ügyfélre
  kattintva lent az összes számlája jelenik meg, minden évből.
- **Mikor fizetnek:** átlag, medián, a határidőre fizetett számlák aránya, és hogy a hónap
  hányadik napján érkeznek a kifizetések.
- **Kifizetetlen számlák:** a legrégebben lejárt elöl, PDF-fel.
- **Számlák:** a teljes lista szűrővel (hónap, ügyfél, állapot, keresés) — kelt, határidő,
  összeg, a fizetés napja, hány nap alatt fizették ki és mennyit késett; PDF; a csatolt
  projekt linkje.

### Hogyan számol

- **Számlázva** = számla, előlegszámla, végszámla és helyesbítő számla, a kelte szerint.
  Nem számít bele a díjbekérő, a szállítólevél, a teszt számla, és a **sztornózott számla a
  sztornójával együtt** (egyik sem, így nem jelenik meg +X az egyik és −X a másik hónapban).
- **Befolyt** = az egyes jóváírások a beérkezésük napja szerint, akármelyik évi számlához
  tartoznak.
- Alanyi adómentes kibocsátónál az összegek bruttók; ÁFA-körösnél a „Számlázva” nettó, a
  befolyt és a kifizetetlen összeg bruttó.
- **Fizetési idő** = a számla keltétől a teljes kifizetés napjáig. **Késés** = a fizetési
  határidő utáni napok.
- Egy ügyfél = egy adószám; adószám nélkül a név (kis- és nagybetű, írásjelek nélkül).
- Pénznemenként külön számol, átváltás nincs. Több kibocsátónál egyszerre egy látszik.
- A **Bevétel** oldal mást mutat: a projektek fizetési ütemtervébe rögzített befizetéseket.
  A Számlázás a számlákat magukat, projekt nélkülieket is.

---

## 5. A 4. fázis: kiállítás a Portálból

Számla és díjbekérő kiállítása, sztornó, díjbekérő törlése és befizetés rögzítése a
Portálból. **Csak a kibocsátó saját fiókja** éri el: a szerver minden művelet előtt a
bejelentkezett személy jogaival olvassa ki a kibocsátót, a vázlatot és a számlát; amit az
nem lát, azzal semmi nem történik.

| Fájl | Mit csinál |
| --- | --- |
| `migrations/20261213000100_billing_issue.sql` | `billing_drafts`: az előkészített bizonylat és az állapota |
| `checks/billing-issue-rollback.sql` | a 4. fázis visszavonása |
| `netlify/functions/szamlazz-writes.mjs` | ellenőrzés, kerekítés, XML, kiállítás, sztornó, törlés, befizetés |
| `netlify/functions/szamlazz.mjs` | új műveletek: `draft`, `discard`, `preview_pdf`, `issue`, `settle`, `storno`, `delete_proforma`, `pay`, `refresh` |
| `portal/src/pages/billing-new.tsx` | **Új számla** (`/billing/new`): űrlap → előnézet → kész |
| `portal/src/features/billing/InvoiceActions.tsx` | egy bizonylat műveletei (befizetés, sztornó, törlés) |
| `portal/src/lib/billingIssue.ts` | a Portál hívásai és olvasásai |
| `portal/src/lib/invoiceMath.ts` | az űrlap élő összegei — ugyanaz a kerekítés, mint a szerveré |
| `tests/szamlazz-issue.spec.ts` | 23 teszt; a Számlázz.hu-t és az adatbázist a teszt játssza |
| `tests/portal-billing-db.spec.ts` | a vázlat-tábla szabályai valódi Postgresen |
| `scripts/portal-billing-check.mjs` | renderelt ellenőrzés: űrlap, előnézet, kiállítás, műveletek |

### A három szabály

1. **Semmi nem megy ki látatlanul.** Az űrlapból a szerver készít bizonylatot: ellenőrzi,
   kiszámolja az összegeket, és vázlatként elteszi egy ujjlenyomattal (sha256). Kiállítani
   csak vázlatot lehet, az előnézeten látott ujjlenyomattal; ha a vázlat közben megváltozott,
   a szerver elutasítja (`CHANGED`). A Portál a „Kiállítás” gomb után még egyszer rákérdez.
2. **Az előnézet nem próbaszámla.** A „PDF-előnézet a Számlázz.hu-ból” az Agent
   `elonezetpdf` kapcsolójával kér PDF-et: bizonylat nem készül, e-mail nem megy ki, a
   könyvelésbe semmi nem kerül.
3. **Semmi nem megy ki kétszer.** A vázlat állapota: `draft` → `issuing` → `issued`, vagy
   `failed` (a Számlázz.hu elutasította), vagy `unknown` (a válasz nem érkezett meg). A
   kiállítás egyetlen feltételes írással foglalja le a vázlatot, így két kattintásból egy
   megy ki. A bizonylat külső azonosítója a vázlat azonosítója (`szamlaKulsoAzon`): ha a
   válasz elveszett, a Portál **nem küldi újra**, hanem ezzel az azonosítóval megkérdezi a
   Számlázz.hu-t, létezik-e. Ha létezik, a vázlat kiállított lesz; ha a küldés után egy
   perccel sincs ilyen bizonylat, a vázlat visszakerül szerkeszthetőre.

### Mit lehet

- **Számla és díjbekérő**: teljesítés, fizetési határidő, fizetési mód, pénznem (HUF, EUR,
  USD, GBP, CHF — devizánál az MNB aznapi árfolyama), nyelv (magyar, angol, német),
  e-számla vagy papír, vevő (korábbi számlából kitölthető), tételek, megjegyzés,
  rendelésszám. A kelte mindig a kiállítás napja.
- **ÁFA**: alanyi adómentes kibocsátónál AAM és az ÁFA-körön kívüli kódok választhatók,
  százalékos kulcs nem. Az összegeket a szerver számolja, forintnál egész forintra.
- **E-mail a vevőnek**: csak ha bepipálod; tárgy és szöveg megadható. Az előnézet megmondja,
  ki kap levelet. Bepipálás nélkül a Portál kifejezetten letiltja a küldést.
- **Részlethez**: Projekt → Fizetési ütemterv → a részlet melletti kis ikon. Az űrlap a
  részlet nevével, összegével és határidejével, az ügyfél legutóbbi számlájának adataival
  indul; kiállítás után a számla a projekthez és a részlethez kapcsolódik (2. fázis).
- **Díjbekérőből számla**: a díjbekérő sorában „Számla kiállítása ebből a díjbekérőből”.
- **Befizetés rögzítése**: a szerver előbb újraolvassa a bizonylatot; többet nem enged
  rögzíteni, mint ami hátravan, és ugyanarra a napra ugyanakkora összeget csak külön
  megerősítéssel. Díjbekérőnél a Számlázz.hu az alapbeállítása szerint kiállítja a számlát.
- **Sztornó**: külön megerősítéssel; a szerver a bizonylat számát is visszakéri, mást nem
  sztornóz. **Díjbekérő törlése** ugyanígy.
- **Vázlatok**: a Számlázás oldal tetején; folytathatók és elvethetők. Itt jelenik meg az is,
  amelyiknek az eredménye nem ismert („Ellenőrzés most”).
- **Figyelmeztetések az előnézeten**: ugyanennek a vevőnek 14 napon belül ugyanekkora összeg;
  a teljesítés dátuma egy hónapnál távolabb van.

### Ami nincs benne

- Előlegszámla, végszámla és helyesbítő számla — ezeket a Számlázz.hu felületén állítsd ki;
  a beolvasás behozza őket.
- Már kiállított számla újraküldése e-mailben: a Számla Agentnek erre nincs művelete.
- Befizetés javítása vagy törlése: a Portál csak hozzáad. Javítani a Számlázz.hu-ban lehet,
  a következő beolvasás átveszi.
- Jarvis és a Claude-csatlakozó: 5. fázis. A vázlat-tábla már jelöli az eredetet
  (`portal`, `jarvis`, `connector`), a szabályok ugyanazok lesznek.

### Feltevések, amiket az első valódi kiállítás igazol

A dokumentáció ezekről nem mond eleget; a kód a legóvatosabb olvasat szerint készült, és
mindegyik esetben kiírja, ha más történik.

- **Előtag.** A számlaszám-előtag az űrlapon szerkeszthető; az alapérték a beolvasott
  sorozat előtagja az elején álló `E-` vagy `D-` nélkül (`E-STR` → `STR`). Ha a Számlázz.hu
  202-es hibát ad („az előtag nem létezik”), a hiba megjelenik, semmi nem készül, és az
  előtag javítható. Az utoljára sikeresen használt előtagot az űrlap megjegyzi.
- **Az előnézet válasza.** A kód a PDF-et a válasz törzséből és az XML `<pdf>` mezőjéből is
  kiolvassa. Biztonsági háló: ha az előnézet válasza mégis számlaszámot adna, és az létezik
  a Számlázz.hu-ban, a Portál beolvassa, a vázlatot lezárja, és megmondja
  (`PREVIEW_ISSUED`) — nem marad észrevétlenül.
- **A díjbekérő száma.** A díjbekérők saját sorozatát a Beállításokban fel kell venni
  (További sorozat), különben a kiállított díjbekérő csak a kiállítás pillanatában kerül a
  naplóba, a későbbi változása nem.
- **Sztornó e-mail.** Bepipálás nélkül a kód nem ad meg vevő e-mail-címet a sztornónál, így
  a Számlázz.hu-nak nincs hova küldenie.
- **Időkorlát.** Egy művelet legfeljebb 9 másodpercig vár a Számlázz.hu-ra. Ha addig nincs
  válasz, az eredmény „nem ismert”, és a 3. szabály szerint tisztázódik.

**Az első valódi számlánál:** nézd meg előbb a PDF-előnézetet (ez igazolja az előtagot és a
kulcsot is, bizonylat nélkül), utána állítsd ki, és vesd össze a Számlázz.hu-ban a számlát az
előnézettel.

### Mibe kerül a Számlázz.hu-nál

A Számla Agent díja havi, sávos, és **csak a kulccsal létrehozott bizonylatok** száma után jár
(számla, díjbekérő, sztornó is): havi 1–50 darab 2 690 Ft + áfa, 51–3 000 darab 9 990 Ft + áfa
(2025. október 1-től érvényes árak, a csomag díján felül, utólag fizetendő). A már létező
bizonylatok adatainak és PDF-jének lekérdezése díjmentes, tehát a beolvasás, a Számlázás oldal
és a PDF-letöltés nem kerül semmibe. A Számlázz.hu felületén kiállított számla nem számít bele.
A leírás nem mondja ki, hogy a befizetés rögzítése és a PDF-előnézet beleszámít-e (bizonylat
egyiknél sem jön létre). A #free csomagban Agenttel sem állítható ki e-számla és díjbekérő.
Forrás: tudastar.szamlazz.hu/gyik/szamla-agent-automatikus-szamlazas-koltsege (2026-12-12).

### Élesítés

A 2. pont sorrendje szerint: `20261213000100_billing_issue.sql` a Supabase SQL Editorban,
utána deploy. Új környezeti változó nincs. A migráció nélkül az oldal működik, de a
„Előnézet” gomb hibát ad (nincs hova tenni a vázlatot), és semmi nem állítható ki.
