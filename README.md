# Úkolníček

Jednoduchý úkolníček ve stylu Asany: úkoly v kategoriích, přetahování myší i prstem, seznam nebo nástěnka,
hlavní pachatel + spolupachatelé, odkazy na weby u každého úkolu, automatické zprávy na Discord, oslavy osobních
milníků a podrobné statistiky.
Vzhled je podle grafického manuálu oddílu Titio. Když někdo splní úkol, přes obrazovku se mu přehraje
náhodná oddílová hláška s animací.

## Co potřebuješ

- hosting s **PHP 7.4+** (rozšíření `pdo_sqlite`, `curl`, `mbstring` – na běžných hostingech jsou)
- možnost spouštět **cron** (nebo aspoň „web cron“ na URL)
- na Discordu: bota (kvůli soukromým zprávám) a/nebo webhook kanálu

Databáze je jeden soubor (SQLite) ve složce `data/`, žádná MySQL není potřeba.

## Instalace

1. Nahraj celou složku `ukolnicek` na web (třeba do `https://tvuj-web.cz/ukolnicek/`).
2. Zkopíruj `config.sample.php` na **`config.php`** a vyplň ho (heslo, `base_url`, Discord – viz níže).
3. Složka `data/` musí být zapisovatelná pro PHP (obvykle práva 775 nebo 755 podle hostingu).
4. Otevři `https://tvuj-web.cz/ukolnicek/`, přihlas se heslem.
5. Tlačítkem **Lidé a Discord** přidej členy týmu a ke každému vyplň jeho Discord ID.
6. Nastav cron (viz níže), aby chodily připomínky smrtolajen.

> **Apache** soubory `config.php`, `lib.php`, `notify.php`, `akce.php`, `dcui.php`, `sablony.php`, `gme.php`, `gcal.php` a složku `data/` chrání přiloženými `.htaccess`.
> **Na nginx** `.htaccess` nefunguje – přidej do konfigurace zákaz přístupu na `/ukolnicek/data/`, `/ukolnicek/config.php` a na ty samé soubory s kódem (`lib.php`, `notify.php`, `akce.php`, `dcui.php`, `sablony.php`, `gme.php`, `gcal.php`).

## Hesla a přístupy

Přihlašovací obrazovka má **tři pole pro hesla** (vedoucí, praktikanti, projekt). Člověk vyplní jen to, které má, a jedno tlačítko *Vstoupit* ho přihlásí.
**Hlavní administrátorské heslo** (superadmin) na obrazovce vidět není: je to jen **odkaz „Hlavní administrátorské heslo“** pod *Zapomenuté heslo?*,
který otevře malý **popup** s polem pro heslo. Chyba (špatné heslo) se píše přímo v popupu; zavřít ho jde tlačítkem *Zrušit*, klávesou Esc
nebo kliknutím vedle okna a rozepsané heslo se zavřením smaže. Pole `#login-pw` z tvého `index.php` se do popupu přestěhuje samo,
`index.php` se kvůli tomu měnit nemusí (zůstává v něm i nápověda `PUMPRDLÍK!`).

| Pole | Kdo ho má | Co uvidí a smí |
|---|---|---|
| **Hlavní administrátorské heslo (superadmin)**, v popupu | ten, kdo spravuje celý úkolníček | úplně všechno: všechny kategorie a úkoly, lidé a **Discord ID**, **noví vedoucí a praktikanti**, statistiky, smazané, **hesla a uživatelé**, promazání dat, Nirvána a zvuk milníků v patičce. Heslo si může změnit přímo v aplikaci (*Uživatelé → Superadmin*). |
| **Osobní heslo vedoucího** | každý vedoucí Titia zvlášť | úkoly a kategorie jako správce, **kromě** všeho, co spravuje superadmin: hesla a uživatelé (*Přístupy*, *Uživatelé*), Discord ID, přidávání vedoucích a praktikantů, nabízení lidí a promazání dat (viz *Co smí vedoucí*). Po přihlášení ho přivítá jeho osobní hláška a ve výpisu i v přehledu **Moje zmínky** vidí, kde ho někdo zmínil. Zapomenuté heslo si nechá poslat na Discord. |
| **Heslo pro praktikanty** | praktikanti – společné, nebo osobní (viz *Uživatelé*) | jen kategorie a úkoly, které jim správce zpřístupnil. Úkoly smí odklikávat, upravovat (název, popis, smrtolajna, odkazy), **komentovat** a řadit v rámci kategorie. Nesmí přidávat ani mazat úkoly, **přidávat nové lidi**, měnit pachatele a kategorie, vidět lidi mimo viditelné úkoly, statistiky ani smazané. **V patičce nevidí Nirvanu ani ikonku zvuku milníků** (patička je pro ně prázdná). |
| **Heslo k projektu** | lidé z jednoho projektu | jen **jedna kategorie** a v ní jen úkoly, které správce označil. Smí je upravovat, odklikávat, **komentovat** a řadit. Stejně jako praktikanti **nesmí přidávat nové lidi** a **nevidí Nirvanu ani zvuk milníků** v patičce. |

Co se rolím nenabízí, server i **odmítne**, když by někdo volal API napřímo (přidání člověka, úpravy kategorií, mazání, statistiky, promazání dat…).

Když je na úvodní obrazovce vyplněných víc polí, musí být **všechna správná** (špatné pole se označí a vymaže, ostatní zůstanou). Je-li správných víc,
platí první v pořadí vedoucí → praktikant → projekt. Hlavní heslo se odesílá samostatně z popupu (server dál umí i kombinaci polí, kdyby někdo volal API napřímo). Každé špatné heslo se počítá jako jeden neúspěšný pokus; po
`login_max_fails` (výchozí 12) pokusech z jedné adresy se přihlášení na 15 minut zamkne.

### Hlavní heslo

V `config.php` je `password`. Můžeš zadat přímo heslo, nebo (bezpečněji) hash:

```
php -r "echo password_hash('tvoje-heslo', PASSWORD_DEFAULT);"
```

Výsledek (začíná `$2y$…`) vlož do `config.php` místo hesla. S tímhle heslem se přihlašuje **superadmin** (původní účet správce, kterého nic nemění). Jen on zakládá a ruší vedoucí s osobními hesly a osobní účty praktikantů, mění jejich hesla a hlášky, spravuje **Discord ID** a nabízení lidí a spouští *Promazat data* (to navíc znovu potvrzuje hlavním heslem).

**Změna hlavního hesla v aplikaci:** patička → **Uživatelé** → záložka **Superadmin**. Zadej současné hlavní heslo a nové (aspoň 8 znaků, nesmí se shodovat s heslem
žádného vedoucího, praktikanta ani projektu). Nové heslo se uloží do databáze (jako hash) a **přebíjí heslo z `config.php`**; všechna ostatní přihlášení superadmina se hned odhlásí.
Vedoucí, praktikanti ani hesla k projektům se tím nemění.

**Discord ID superadmina:** ve stejné záložce. Stačí na zapomenuté heslo (viz níže); smí být **stejné jako Discord ID vedoucího** (třeba tvoje vlastní).
Pokud chceš mít u úkolů i zmínky (@) pro sebe, vyber tamtéž, **kdo jsi v seznamu lidí** – komentáře se pak dál podepisují „Superadmin“, ale zmínky tě najdou.

**Zapomenuté hlavní heslo:** na přihlašovací obrazovce *Zapomenuté heslo* → napsat slovo `superadmin` → jednorázové heslo přijde do soukromé zprávy na Discordu (viz *Zapomenuté heslo*).
Kdyby to nešlo (chybí Discord ID, bot neběží…), je tu záchranná brzda přes soubor: vytvoř na serveru ve složce `data/` **prázdný soubor `RESET-SUPERADMIN.txt`**.
Při dalším přihlášení se heslo uložené v aplikaci zruší (soubor se sám smaže) a zase platí heslo z `config.php`.

### Vedoucí s osobním heslem (Uživatelé)

V patičce (jen superadmin) tlačítko **Uživatelé**, záložka **Vedoucí**. Vyber člověka ze společného seznamu lidí (*Lidé a Discord*),
zadej mu **osobní heslo** (tlačítko *Vymyslet* dá silné heslo ze tří slov a čísla, aspoň 8 znaků) a případně **osobní hlášku**.
Heslo se po uložení **ukáže jen jednou**, aby ses ho mohl předat; v databázi je uložené jen jako hash, takže se z ní už nedá zjistit
(zapomenuté heslo prostě nastavíš znovu). Každý vedoucí musí mít **jiné** heslo a žádné se nesmí shodovat s hlavním.
Vedoucí si své heslo **dobrovolně změnit nemůže** (mění ho superadmin, nebo si ho vedoucí vytvoří znovu po *Zapomenutém heslu*, viz níže).
Změna nebo odebrání hesla vedoucího hned odhlásí na všech zařízeních.
Odebráním vedoucího zůstane člověk v seznamu lidí, jen se už nepřihlásí. Vedoucí zakládá a ruší **jen superadmin**.

- **Hláška po přihlášení:** po přihlášení vedoucího se nahoře ukáže jeho osobní hláška (v textu se `{jmeno}` nahradí jeho jménem). Když ji
  superadmin nenapíše, vybere se náhodná z pěti výchozích (jsou vypsané dole v okně *Uživatelé*). Hlášku mění **jen superadmin**;
  tlačítko *Ukázat* ji zobrazí tak, jak ji vedoucí uvidí.
- **Zmínky:** u každého úkolu, ve kterém je komentář se zmínkou vedoucího, který si ho ještě nepřečetl, má vedoucí **hned v úvodním výpisu všech úkolů**
  výraznou růžovou značku **@ zmínka** (v nadpisu kategorie je navíc počítadlo takových úkolů). Zmínka se počítá za přečtenou, když vedoucí
  detail úkolu otevře – pokud si ji ručně neoznačil jako nepřečtenou (viz níže).
- **Moje zmínky na úvodní stránce:** nahoře nad kategoriemi je výrazný panel **Moje zmínky** (jde sbalit a sbalení si úkolník pamatuje). Nahoře jsou zmínky **připnuté k vyřešení**,
  pod nimi **nepřečtené**. U každé je odkaz na úkol (otevře detail s komentářem) a tlačítka **Přečteno / Nepřečteno** a **Připnout / Odepnout**.
  Totéž jde přímo v detailu úkolu u komentáře, kde jsi zmíněn. Přečtená zmínka z panelu zmizí, pokud není připnutá; připnutá tam zůstane, dokud ji neodepneš.
  **Nepřečtená** zůstane nepřečtená i po otevření úkolu, dokud ji sám neoznačíš jako přečtenou. Připnuté úkoly mají ve výpisu i značku **k vyřešení**.
- **Superadmin a zmínky:** superadmin není v seznamu lidí, takže se mu zmínky zpočátku neukazují (v úvodu je k tomu nápověda). Stačí v *Uživatelé → Superadmin* vybrat, kdo jsi
  (komentáře se dál podepisují „Superadmin“). Pokud je to stejný člověk, jako je některý vedoucí, sdílíte stav zmínek.

### Zapomenuté heslo (vedoucí a superadmin)

1. Na přihlašovací obrazovce pod tlačítkem *Vstoupit* klikni na **Zapomenuté heslo**, napiš své **jméno vedoucího** (nebo slovo `superadmin`) a dej *Poslat jednorázové heslo*.
2. Úkolníček ti do **soukromé zprávy na Discordu** pošle náhodné jednorázové heslo tvaru `xxxx-xxxx-xxxx`. Platí **hodinu**, nový požadavek jde nejdřív za dvě minuty.
   Zpráva se pošle i tehdy, když máš jinak DM vypnuté (jde o zabezpečení účtu).
3. Zadej ho na přihlašovací obrazovce do pole svého účtu (vedoucí: *Osobní heslo vedoucího*, superadmin: odkaz *Hlavní administrátorské heslo* → popup; po „Zpět na přihlášení“ se popup otevře sám). Úkolník tě pustí jen na jedinou stránku
   a **donutí tě vytvořit si nové heslo** (aspoň 8 znaků, nesmí se shodovat s žádným jiným heslem v úkolníčku). Dokud ho nezadáš, nic jiného nejde otevřít ani zavolat přes API.
4. Po změně se z účtu odhlásí všechna ostatní zařízení; vedoucí uvidí svůj pozdrav.

**Jméno se píše volně:** nezáleží na velikosti písmen ani na diakritice, takže `Mája`, `maja` i `MÁJA` pošlou heslo stejné osobě (stejně `Superadmin`, `hlavní`, `admin`). Když si ve jménech
vedoucích odpovídají dva lidé jen diakritikou (třeba *Mája* a *Maja*), vyhrává ten, jehož jméno se shoduje přesně (jen bez ohledu na velikost písmen). Pokud se přesně neshoduje ani jedno, **nepošle se nikomu nic**,
aby heslo nedostal někdo jiný, než kdo o něj žádal. Napiš pak jméno tak, jak je v úkolníčku.
Odpověď je pro každé jméno stejná („Pokud účet existuje…“), takže se z ní nedá zjistit, kdo vedoucím je, a požadavky se počítají do limitu neúspěšných přihlášení.
**Podmínky:** vedoucí musí mít v úkolníčku Discord ID a osobní heslo (u zrušeného účtu bez hesla obnova nejde), musí běžet Discord bot (`discord_bot_token`) a musíš sdílet server s botem.
Jednorázové heslo je v soukromé zprávě na Discordu vidět čitelně – po odeslání se z fronty zpráv hned maže, v databázi je jen jeho hash.

### Co smí vedoucí a co jen superadmin

| | superadmin | vedoucí |
|---|---|---|
| úkoly, kategorie, komentáře, přetahování, smazané | ano | ano |
| **hlavní pachatel a spolupachatelé** u úkolu (v panelu úkolu i při zakládání nového) | mění | **mění, každý vedoucí u každého úkolu** (i cizího, splněného a v kategorii s heslem k projektu); přidat jde jen ten, kdo se zrovna nabízí |
| **Discord ID** u lidí | mění | nemění (jen vidí) |
| zapnout/vypnout **soukromé zprávy (DM)** | u všech | **jen u sebe** |
| přepínač **nabízet?** u lidí | ano | ne |
| přidat člověka do celého úkolníčku | ano | ne |
| přidat člověka **jen pro jednu kategorii** | ano | ano (jméno a barvu těchto lidí smí měnit a smazat je, Discord ID nemají) |
| zakládat a rušit **vedoucí** a **praktikanty**, měnit jejich hesla a hlášky | ano | ne |
| **heslo pro praktikanty** (zapnutí role, tlačítko *Přístupy*) | ano | ne |
| **hesla k projektům** v nastavení kategorie a **kdo co uvidí** (praktikanti i držitelé hesla: celou kategorii, nebo jen vybrané úkoly), přepínače viditelnosti u úkolů | ano | **ano** (od kola 15; heslo k projektu vedoucí vidí a mění) |
| změna vlastního hesla | v nastavení (*Superadmin*) | jen přes *Zapomenuté heslo* |

Co vedoucí nesmí, se mu v rozhraní nenabízí a server to **odmítne** i při přímém volání API.

### Osobní účty praktikantů

Ve stejném okně *Uživatelé* na záložce **Praktikanti** zakládá superadmin praktikanty jako nové uživatele s nižšími oprávněními:
jméno a osobní heslo (aspoň 6 znaků, zase se ukáže jen jednou). Praktikant se přihlásí do pole **Heslo pro praktikanty** svým heslem,
vidí a smí totéž co ostatní praktikanti (viz níže), jeho komentáře jsou podepsané jeho jménem a po přihlášení ho úkolník osloví.
Společné heslo pro praktikanty (*Přístupy*) funguje dál; role praktikanta je zapnutá, dokud existuje aspoň jedno z hesel.
Změna nebo odebrání hesla praktikanta ho odhlásí. Nastavení viditelnosti (co praktikanti vidí) je **společné pro všechny praktikanty**.

### Praktikant

1. V patičce klikni na **Přístupy** a zadej (nebo nechej *Vymyslet*) **heslo pro praktikanty**. Bez hesla je role vypnutá
   a nikde se nic o praktikantech nenabízí. Heslo musí být jiné než hlavní heslo i než hesla k projektům.
2. Pak **u každé kategorie** (klik na její název) zvol **Praktikanti vidí**: *jen úkoly, které označím* (výchozí),
   nebo *celou kategorii*. To smí **každý vedoucí**, ne jen superadmin (roli praktikantů a jejich společné heslo ale zapíná jen superadmin).
3. U kategorie v režimu „jen úkoly“ zapneš (jako vedoucí i superadmin) **u jednotlivých úkolů** v detailu přepínač **viditelný pro praktikanty**.
   Ve výchozím stavu není vidět nic. U označených úkolů je v seznamu značka čepice, u kategorie viditelné celá je značka v nadpisu.
   Kategorie, ve které praktikant nic nevidí, se mu vůbec neukáže.
4. Přehled „co praktikanti vidí“ je dole v okně *Přístupy*.

Pravidla: přepnutí kategorie z „celé“ zpátky na „jen úkoly“ začíná od nuly (nic nezůstane označené), stejně jako
přesun úkolu do jiné kategorie, smazání a obnovení. **Změna hesla** praktikanty hned odhlásí (na přihlašovací obrazovce
uvidí proč). **Smazání hesla** roli vypne a všechno, co bylo zpřístupněné, se vrátí do výchozího stavu – kdo heslo dostane
později, nezdědí nic ze starého nastavení. Praktikant dostane ze serveru jen to, co smí vidět: ani jména, Discord ID
ani úkoly, které mu nepatří, se do jeho prohlížeče neposílají, a server hlídá i přímé zásahy do API.

### Heslo k projektu

V úpravě kategorie (klik na název) zadej **Heslo k projektu** (nebo *Vymyslet*). Kdo se s ním přihlásí, uvidí jen tu kategorii
a v ní jen úkoly s přepínačem **viditelný s heslem k projektu** (u úkolu v kategorii s heslem, výchozí je nic). Může je upravovat,
odklikávat a řadit. **Nové lidi přidávat nesmí** – ty zadává jen správce (dřív to šlo jen pro tuhle kategorii; lidé,
které takto kdysi někdo zadal, v databázi zůstávají a správce je najde v okně *Lidé a Discord* pod názvem kategorie).
**Heslo i to, co držitel hesla uvidí, nastavuje v úpravě kategorie superadmin i každý vedoucí** (vedoucí heslo vidí a smí měnit): přepínač *jen úkoly označené klíčkem* (výchozí) nebo *všechny úkoly kategorie*. Praktikant a držitel hesla k projektu v nastavení kategorie nic nevidí ani nemění.
V druhém režimu držitel hesla vidí a upravuje všechno, co v kategorii je, **včetně úkolů, které v ní vzniknou později**, a nic se nemusí označovat (klíčky u úkolů se pak
neukazují). Přepnutí zpět na označené úkoly začíná od nuly (nic není označené, dokud to neoznačíš). Změna hesla držitele odhlásí, zrušení hesla vymaže označení úkolů a vrátí režim
na označené úkoly. Každá kategorie má své heslo, hesla se nesmí opakovat.
*Když se po přihlášení heslem k projektu zobrazí prázdná kategorie, v kategorii nejsou žádné úkoly označené klíčkem; přepni ji na režim všech úkolů, nebo úkoly označ.*
Když správce kategorii označí jako **vyřešenou** (viz *Ovládání*), držitel jejího hesla už v ní nic nevidí a úkolník mu to napíše.

> Hesla praktikantů a projektů jsou v databázi uložená čitelně (správce je potřebuje vidět a předat dál), proto je
> používej jako jednoduchou pojistku, ne jako ochranu citlivých údajů. Chrání-li web navíc jiná brána (třeba Cloudflare
> Access), platí i pro ně – praktikant nebo držitel hesla k projektu musí projít i jí.

## Discord

### 1) Soukromé zprávy pachatelům (bot)

1. Na <https://discord.com/developers/applications> vytvoř **New Application** → záložka **Bot** → **Reset Token** a token zkopíruj do `discord_bot_token`.
2. Záložka **OAuth2 → URL Generator**: zaškrtni scope `bot`, oprávnění **Send Messages**, otevři vygenerovaný odkaz a bota přidej na váš Discord server.
3. Bot může psát jen lidem, kteří s ním **sdílejí server** a mají povolené zprávy od členů serveru
   (Nastavení serveru → Soukromí → *Povolit přímé zprávy od členů serveru*).
4. Každému členovi v úkolníčku vyplň **Discord ID**: v Discordu zapni *Nastavení → Pokročilé → Vývojářský režim*,
   klikni pravým na uživatele → *Kopírovat ID uživatele*. Je to dlouhé číslo, ne přezdívka.
5. V okně **Lidé a Discord** použij tlačítko **Test DM** – hned uvidíš, jestli zpráva dorazila.

Soukromou zprávu dostane hlavní pachatel i všichni spolupachatelé: při přidělení úkolu, při změně smrtolajny a v připomínkách smrtolajen.
**Nový úkol se 30 minut ustaluje.** Kdo zakládá úkol, vyplňuje ho postupně (lidi, smrtolajnu, popis…). Proto se **po založení 30 minut (`new_task_hold_min`) neposílá nic**: ani „Byl ti přidělen úkol“, ani „Zadáno“ do kanálu, ani „Změna smrtolajny“, ani zprávy o dalších lidech, které k úkolu přidáš. Po uplynutí doby odejde **jedno oznámení s konečnými údaji**: každý, kdo je u úkolu v tu chvíli, dostane soukromou zprávu „Byl ti přidělen úkol“ (kdo mezitím odešel, nic) a do kanálu jde jedno „Zadáno“. Od té chvíle se každá změna hlásí jako dřív. Oznámení odesílá cron a automatická kontrola po každé změně a přihlášení, takže přijde nejpozději při nejbližším průchodu po uplynutí doby (WEDOS cron do hodiny; kdokoli něco změní nebo se přihlásí, odejde hned). Hotový nebo smazaný úkol se neoznamuje a po dobu držení se k němu neposílají ani připomínky. Úkol založený ze šablony (je hotový celý) a import z CSV s oznámeními se oznamují hned. `new_task_hold_min = 0` vrátí chování „oznámit hned“.

**Výjimka:** když si člověk **nový úkol sám založí** a označí se v něm jako hlavní pachatel nebo spolupachatel, soukromou zprávu o tom nedostane (ví to, sám to právě udělal). Do společného kanálu zpráva o zadání přijde jako vždy. Týká se to jen **založení** úkolu (a importu z CSV s oznámeními); když ho pak někdo přidá k úkolu později, nebo když člověk přidá sám sebe do už existujícího úkolu, zpráva se pošle normálně.

**Heslo k projektu a odkaz k přihlášení v soukromých zprávách:** když se zpráva týká úkolu v kategorii, která má **heslo k projektu**,
přibude na její konec řádek `🔑 Heslo k projektu **Název kategorie**: heslo` a `🔗 Přihlášení: <odkaz>`. Týká se to všech soukromých zpráv o úkolu:
přidělení, změny smrtolajny, **znovuotevření**, **zmínky v komentáři** i **souhrnných připomínek** (tam je u každého projektu, ve kterém má člověk úkoly, jedno heslo a odkaz jen jednou).
Odkaz je `base_url` z `config.php`; když tam není, použije se `https://oddiltitio.cz/zmrt`.
- Heslo se posílá **jen do soukromých zpráv, nikdy do společného kanálu**.
- **Vedoucí (s osobním heslem) a superadmin** heslo k projektu v soukromých zprávách **nedostanou** – ti se přihlašují svým heslem
  (heslo k projektu najdou v nastavení kategorie). Superadmin se pozná podle toho, že si v *Uživatelé → Superadmin* zvolil, kdo je.
- Heslo se bere z kategorie v okamžiku odeslání. Po změně nebo zrušení hesla k projektu se do dalších zpráv dostane nové (nebo žádné).
- Heslo ukáže jen ten úkol, který je u projektu označený jako **viditelný** (přepínač u úkolu); ostatní úkoly kategorie se s ním nezobrazí.

**Vypnutí soukromých zpráv u jednotlivce:** v okně **Lidé a Discord** má každý člověk přepínač **DM**. Když ho vypneš,
dotyčný nedostává žádné soukromé zprávy od úkolníčku (zadání úkolu, změna smrtolajny, připomínky smrtolajen, oslavy).
Zprávy do společného kanálu se posílají dál a člověk v nich zůstává zmíněný. Zprávy, které na vypnutého člověka už
čekaly ve frontě, se také nepošlou. Tlačítko **Test DM** funguje i při vypnutém přepínači. Nový člověk má DM zapnuté.

### 2) Společný kanál (zadáno / vyřešeno / smrtolajny)

Stačí jedna z možností:

- **Webhook** (nejjednodušší): v kanálu *Upravit kanál → Integrace → Webhooky → Nový webhook*, zkopíruj URL do `discord_channel_webhook`.
- **ID kanálu** + bot: do `discord_channel_id` dej ID kanálu (bot v něm musí mít právo psát).

Do kanálu chodí: 📌 zadáno, ✅ vyřešeno („Napáchali: …“), 📅 změna smrtolajny, denní souhrn blížících se smrtolajen,
🚨 velké upozornění na úkoly po smrtolajně, 🎉 oslava každého 100. splněného úkolu týmu a 🏆 oslava 500., 1000. … úkolu
jednoho člověka a ↩️ **znovuotevření**: když někdo vyřešený úkol zase označí jako nevyřešený, pošle se zpráva do kanálu **i do soukromých zpráv
řešitelů** (hlavní pachatel a spolupachatelé, kdo má Discord ID a zapnuté DM; kdo úkol otevřel, se napíše). Každé odznačení pošle zprávu znovu. Pokud nechceš pachatele v kanálu pingovat, nastav `channel_mentions` na `false`.

**Vlákno místo kanálu:** zprávy můžeš posílat do vlákna (Discord *thread*). U bota dej do `discord_channel_id` ID vlákna
(vlákno je pro Discord také kanál). U webhooku připoj k jeho adrese `?thread_id=ID_VLÁKNA`. Nic dalšího se nemění.
Pozor: Discord vlákna po čase sám archivuje, proto vláknu nastav nejdelší dobu do archivace.

## Připomínky smrtolajen (cron)

Připomínky posílá `cron.php` (a navíc se kontrola spouští sama po změnách a přihlášení, viz níže). Spouštěj ho každých 15–60 minut,
**nebo každou minutu, když chceš používat čas smrtolajny** (zpráva přijde přesně v ten čas, viz *Čas smrtolajny*):

- **Cron na serveru:**
  ```
  */15 * * * * php /cesta/k/ukolnicek/cron.php
  * * * * *    php /cesta/k/ukolnicek/cron.php     # když chceš zprávy přesně v čas smrtolajny
  ```
- **Hosting bez CLI cronu** (nebo „web cron“ / cron-job.org): vyplň `cron_key` v `config.php` a volej
  `https://tvuj-web.cz/ukolnicek/cron.php?key=TVUJ_KLIC`.

Výchozí chování (nastavuje se v `config.php`):

| Nastavení | Výchozí | Význam |
|---|---|---|
| `reminder_days` | `[3, 1, 0]` | připomene 3 dny předem, den předem a v den smrtolajny |
| `reminder_hour` | `8` | připomínky se posílají od 8:00 |
| `overdue_max` | `3` | po smrtolajně připomíná ještě 3 dny |
| `overdue_repeat_days` | `30` | úkol, který je pořád po smrtolajně, se připomene znovu 30, 60, 90… dní po smrtolajně (`0` = vypnuto) |

**Úkoly po smrtolajně** se do kanálu vypisují zvlášť, pod velkým nadpisem `🚨🚨 ÚKOLY PO SMRTOLAJNĚ 🚨🚨`,
každý jako výrazný blok s pachateli a počtem dní zpoždění. Pachatelé dostanou soukromou zprávu
s nadpisem „Úkoly po smrtolajně“ nad ostatními připomínkami.

Každá připomínka se pošle **jen jednou**. Lidé s více úkoly dostanou jednu souhrnnou zprávu, ne
spoustu jednotlivých. Hotové úkoly se nepřipomínají. Zprávy, které Discord odmítne (výpadek, limit),
se při dalším běhu cronu zkusí znovu (nejvýš 6×).

Test hned po instalaci: `php cron.php --force` (ignoruje nastavenou hodinu). Další příkazy: `--zaloha` (záloha hned), `--souhrn` (měsíční souhrn hned), `--kalendar` (srovná společný kalendář red flag a kalendáře propojené s Googlem), `--tyden` (týdenní přehled „co hoří“ hned), `--zaloha-discord` (zašifrovaná záloha do kanálu hned).

### Kontrola smrtolajen sama po změně a po přihlášení

Stejná kontrola jako v `cron.php` (zařazení připomínek + odeslání čekajících zpráv) se spustí **sama na pozadí po každé
změně v úkolníčku** (nový, upravený, přesunutý, splněný nebo smazaný úkol, úpravy kategorií a lidí), **po přihlášení**
a **při otevření stránky**. Uživatel na ni nečeká, odpověď se pošle dřív. Mezi dvěma automatickými kontrolami je odstup
60 sekund (častější změny kontrolu nespouštějí znovu) a kontroly se zamykají, takže se s cronem nikdy nepřekryjí
a žádná připomínka se nepošle dvakrát. Neposílají se mimo nastavenou hodinu (`reminder_hour`), stejně jako u cronu.
Cron je tak hlavně pojistka na dny, kdy do úkolníčku nikdo nezajde. V `config.php` jde chování změnit:

| Nastavení | Výchozí | Význam |
|---|---|---|
| `auto_cron` | `true` | `false` vypne automatickou kontrolu (zůstane jen cron) |
| `auto_cron_gap` | `60` | nejkratší odstup mezi automatickými kontrolami v sekundách (`0` = po každé změně) |
| `new_task_hold_min` | `30` | po založení nového úkolu se tolik minut neposílají na Discord žádné zprávy o zadání ani o změnách (viz *Nový úkol se 30 minut ustaluje*); `0` = oznamovat hned |
| `session_days` | `30` | kolik dní zůstane člověk přihlášený od své poslední návštěvy (viz *Aby tě to neodhlašovalo*) |
| `first_login_question` | `true` | `false` vypne otázku „Kdo jsi?“ při úplně prvním přihlášení (viz níže) |
| `first_login_answers_file` | `'data/kdo-jsi.txt'` | kam se zapisují odpovědi na „Kdo jsi?“ (textový soubor na serveru); `''` = nezapisovat (viz níže) |

### Čas smrtolajny (zpráva přesně v ten čas)

U každého úkolu jde k datu smrtolajny nastavit i **čas** (nepovinně): v detailu úkolu vedle data, v okně *Nový úkol*, v šablonách úkolů,
v balíčcích akcí, v šablonách kategorií a v zápisu ze schůzky. Bez data se čas nedá zadat; když datum zrušíš, zruší se i čas. Tlačítko **Bez času** vrátí smrtolajnu jen na den.

- **Zpráva v ten čas:** když čas smrtolajny uplyne, přijde **soukromá zpráva hlavnímu pachateli i každému spolupachateli** („⏰ Čas na splnění vypršel…“,
  s tlačítkem *Hotovo*, pokud jsou tlačítka zapnutá). Každá smrtolajna se oznámí **jednou**; když čas přesuneš, oznámí se znovu v nový čas. Splněné úkoly se neoznamují.
  Čas nastavený rovnou do minulosti se **zpětně neoznamuje**. Denní připomínky a souhrny fungují jako dřív, jen u úkolu s časem ukazují i čas.
- **Jak přesné to je:** oznámení se posílá při každém průchodu kontroly (cron nebo automatická kontrola po práci v úkolníčku), takže přesnost dává frekvence cronu.
  **Pro minutovou přesnost nastav cron na každou minutu** (`* * * * * php …/cron.php`, nebo web cron `…/cron.php?key=…` jednou za minutu). Při cronu každých 15 minut přijde
  zpráva do 15 minut po čase. Oznámení se posílá **i mimo hodinu připomínek** (`reminder_hour`) a nebrzdí ho odstup `auto_cron_gap`.
- **Po výpadku cronu:** co uplynulo před víc než `due_alert_window_min` minutami (výchozí `360`, tedy 6 hodin), se už neoznamuje (zpráva „právě teď“ by byla nepravdivá);
  o zpožděném úkolu dávají vědět běžné připomínky po smrtolajně.
- **Kalendáře:** úkol s časem je v Google Kalendáři i v odběru ICS jako událost s časem na 30 minut (v odběru ICS s upozorněním 15 minut předem), bez času jako celodenní.

| Nastavení | Výchozí | Význam |
|---|---|---|
| `due_alert_window_min` | `360` | jak staré oznámení „čas vypršel“ se ještě pošle (po delším výpadku cronu se jen potichu označí) |

**Úkolník za Cloudflare Access (přihlášení přes Google):** cron, který jen volá adresu (třeba u WEDOSu), se k `cron.php`
nedostane, protože ho Access pošle na přihlášení. Vytvoř v Zero Trust druhou aplikaci jen pro cestu `ukolnicek/cron.php`
s politikou **Bypass** (*Include: Everyone*) a v `config.php` nastav dlouhý náhodný `cron_key`. Bez správného klíče
vrací `cron.php` 403. Cron spuštěný přímo na serveru (`php cron.php`) žádnou výjimku nepotřebuje.

## Oslavná zpráva na Discordu při každé stovce

Když se celkový počet splněných úkolů (za všechny lidi dohromady) dostane na 100, 200, 300 a tak dále, pošle úkolníček
**hezky zformátovanou zprávu (Discord embed)** do společného kanálu a **soukromě všem, kdo mají Discord ID a zapnuté DM**.
Text je oslavný a podporující a připomíná, že za každým úkolem je něčí čas a péče, často nenápadná, a přesto nepostradatelná.
V soukromé zprávě je navíc osobní podíl příjemce (na kolika splněných úkolech byl pachatelem nebo spolupachatelem).
Střední odstavec se u dalších stovek střídá a každá stovka má svou barvu z palety Titia; u tisícovek je zvláštní nadpis.

Počítání: každý úkol se do celku započítá **jednou**, dokud je splněný. **Vrátíš-li úkol na nehotový, splnění se z celku i ze
statistik odečte** (úkol se tváří, jako by nikdy splněný nebyl) a při dalším splnění se započítá znovu. Smazání hotových
úkolů počet nesníží. Stejné číslo ukazuje patička „Co jsme všechno napáchali“. Už oslavená stovka se nikdy nezopakuje
(ani když se úkol odškrtne, vrátí a odškrtne znovu) a žádná stovka se neposílá dvakrát. Už dosažené stovky se při
aktualizaci staré databáze neoslavují zpětně.
Text zprávy je ve funkci `milestone_embed()` v souboru `notify.php`.

## Osobní milníky (každý 50. úkol člověka)

Kdo splní svůj **50., 100., 150., 200. … úkol**, dostane odměnu: přes obrazovku se objeví velká karta s číslem milníku
(„Padesátka!“, „Stovka!“, „Dvoustovka!“ …) a jménem, přehraje se **fanfára a potlesk** a **tleskající ruce** to odtleskají.
Počítá se **každý splněný úkol, na kterém člověk byl – jako hlavní pachatel i jako spolupachatel**. Když milník padne
na úkol, který má víc lidí, karta je ukáže všechny.

- Oslava se přehraje v prohlížeči toho, kdo úkol odškrtl (přihlášení je společné, takže se neví, kdo sedí u počítače;
  proto karta jmenuje ty, jimž milník patří).
- Každý milník se slaví **jen jednou**: vrácení úkolu na nehotový osobní počet sníží (splnění se ze statistik odečte),
  ale už oslavený milník se po novém splnění nezopakuje. Při aktualizaci staré databáze se nic nespouští zpětně.
- **Každý 500. úkol člověka** (500, 1000, 1500 …) je velký milník: stejná oslava, ale navíc se **do společného kanálu
  (nebo vlákna) i soukromou zprávou všem lidem** s Discord ID a zapnutými DM pošle zpráva, která člověka oceňuje, ať to
  vědí všichni. Člověk sám dostane vlastní znění („Tvůj 500. splněný úkol“).
- Zvuk je syntetizovaný přímo v prohlížeči (žádné soubory ke stažení). Prohlížeč ho pustí až po prvním kliknutí na stránku.
  Zvuk je **ve výchozím stavu zapnutý**; vypnout ho jde malou ikonkou reproduktoru dole v patičce (pamatuje si ji prohlížeč;
  vidí ji jen správce). Bez zvuku se karta i ruce ukážou dál.
  Při systémovém „omezení pohybu“ se ukáže klidná karta bez animací.
- Kartu zavřeš kliknutím, Esc, nebo se zavře sama (po 8 s, velký milník po 11 s).
- Krok milníků je `PERSONAL_STEP` (50) a `PERSONAL_BIG_STEP` (500) v `lib.php`.

## Statistiky

V patičce je tlačítko **Statistiky**, které otevře okno s čísly i grafy. Nahoře se volí **období** (Vše, Rok, 90 dní, 30 dní,
7 dní, Vlastní od–do) a **člověk** (jeho úkoly jako pachatele i spolupachatele). Záložky:

- **Přehled** – kolik se splnilo, průměr za týden, nejlepší den, série dní se splněním, kolik včas, typická doba řešení,
  kolik je právě otevřeno a po smrtolajně, nejaktivnější člověk; graf splněných úkolů v čase, kdo táhne, poslední splněné.
- **V čase** – zadáno a splněno po dnech / týdnech / měsících, narůstání celkem, kalendář splnění po dnech, měsíc po měsíci (tabulka).
- **Lidé** – tabulka (celkem, jako hlavní pachatel, jako spolupachatel, posledních 30 dní, týdně, včas, další milník;
  řadí se kliknutím na záhlaví), kdo kolik, síň slávy (osobní i týmové milníky), kdo kdy po měsících a složení v čase.
- **Kategorie** – splněno podle kategorií, co je právě otevřeno a po smrtolajně, tabulka s % včas a typickou dobou a přehled, kdo v čem pracuje.
- **Kdy** – podle dne v týdnu, podle hodiny a mapa den × hodina; víkend a noc.
- **Smrtolajny a rychlost** – včas / po smrtolajně / bez smrtolajny, rozložení vůči smrtolajně a doba řešení, nejdéle řešené
  úkoly a úkoly, které jsou právě po smrtolajně.
- **Záznam** – každé splnění s datem a časem, pachateli, kategorií a smrtolajnou; **stažení do CSV** (otevře se v Excelu).

Najetím myši (nebo klávesnicí) na sloupec či políčko se ukáže bublina s přesným číslem. U každého grafu je pro čtečky
obrazovky popisek. Okno se přizpůsobí šířce displeje.

**Odkud se čísla berou:** od této verze úkolníček u každého splnění ukládá **historii** (kdy, kdo byl na úkolu, kategorie,
smrtolajna). Splnění **z doby před touto verzí** se při prvním spuštění doplní ze stávajících hotových úkolů (podle data
splnění). Úkoly, které už byly dřív smazané, v historii nejsou – číslo „Celkem splněno“ je ale zachované a okno na to
upozorní. Smazaní lidé a kategorie ve statistikách zůstávají s označením „odebrán(a)“. Smazání hotového úkolu historii
nepoškodí. **Vyřešené úkoly se počítají vždy** – i když se pak smaže úkol nebo celá kategorie. Smazané *nevyřešené* úkoly se
do statistik nepočítají. Všechny časy jsou v časové zóně serveru (`timezone` v `config.php`).

**Vrácení úkolu na nehotový** splnění **ze statistik i z počítadla odebere** (z historie, ze síně slávy i z grafů), takže se
úkol tváří, jako by hotový nikdy nebyl. Až ho znovu splníš, započítá se znovu. Už oslavený milník (stovka týmu, 50. úkol
člověka) se tím neodebírá a po novém splnění se nezopakuje.

**Jednorázový úklid při aktualizaci:** dřívější verze počítaly vrácené úkoly jinak, takže v počítadle a historii mohla
zůstat „duchy“ splnění úkolů, které jsou dnes nehotové (proto třeba patička hlásila jiné číslo, než kolik je opravdu hotovo).
Při prvním spuštění nové verze se tahle splnění odstraní a před tím se uloží záloha `data/zaloha-pred-uklidem-….sqlite`.
Proběhne to jen jednou. Chceš-li počítat od nuly, použij **Promazat data** (viz níže).

## Nabízet? (kdo se zrovna nabízí)

V okně **Lidé a Discord** má každý člověk přepínač **nabízet?**. Když je **vypnutý**, člověk zůstává přiřazený u úkolů,
kde už je, ale **nenabízí se ve výběru** u dalších úkolů – ani jako hlavní pachatel, ani jako spolupachatel
(v detailu úkolu ani v novém úkolu). Hodí se na někoho, kdo má pauzu. Po zapnutí se vrátí.
Hlídá to i server: úkol se vypnutému člověku nedá nově přidělit ani jiným způsobem. Filtr „podle pachatele“ nahoře
ukazuje všechny, aby šlo dohledat i staré úkoly.

## Názvosloví a formát času

V celém úkolníčku (stránka, Discord zprávy, README) platí: **hlavní pachatel** (dřív hlavní řešitel), **spolupachatel**
(dřív spoluřešitel) a **smrtolajna** (dřív termín). Datum a čas se všude píší jako **DD. MM. RRRR, HH:MM**
(například `20. 11. 2026, 07:02`).

## Ovládání

- **Přetahování:** úkol chyť za ⋮⋮ (na nástěnce za celou kartu) a přetáhni na jiné místo nebo do jiné kategorie.
  Stejně se přeskupují i **celé kategorie** (za ⋮⋮ v nadpisu) – v seznamu nahoru a dolů, na nástěnce doleva a doprava; pořadí se ukládá. Na mobilu se tahá vždy za ⋮⋮.
- **Pozdrav po přihlášení:** vedoucí po přihlášení dostane **velké okno uprostřed obrazovky** s ztmaveným pozadím, mávající rukou, osobní hláškou
  a **zvukem**. Zavře se tlačítkem *Jdeme na to*, klávesou Esc, klikem mimo, nebo samo po 12 sekundách (ukazuje to proužek dole; po najetí myší nebo zaostření se odpočet zastaví).
- **Zvuky a ztlumení:** v okně pozdravu a v patičce je přepínač zvuku. Když zvuky vypneš, **zůstanou vypnuté natrvalo** (ukládá se k tvému účtu na serveru
  i v prohlížeči, přežije odhlášení, zavření i jiné zařízení), dokud je sám znovu nezapneš. Nirvána zůstává jen na vlastní kliknutí.
- **Rychlé přidání:** „＋ Přidat úkol“ pod kategorií, napiš název a Enter – úkol se založí a **rovnou se otevře jeho detail**
  k úpravě (pachatelé, smrtolajna, popis…). Stejně to funguje v okně *Nový úkol* (tlačítko *Přidat úkol* nahoře):
  Enter v názvu úkol vytvoří a otevře detail, tlačítko *Přidat* ho jen vytvoří.
  V okně je hned pod názvem **pole Popis** (nepovinné, až 5000 znaků, víc řádků; Enter v něm jen zalomí řádek). Popis se uloží s úkolem a je vidět v jeho detailu.
  Když vybereš šablonu, popis šablony se do pole předvyplní a můžeš ho upravit; ručně napsaný popis šablona nepřepíše.
- **Nová kategorie přímo v okně *Nový úkol*** (superadmin a vedoucí): v seznamu kategorií je na konci **＋ Nová kategorie…**. Vyplníš název a vybereš barvu, kategorie se založí těsně před úkolem
  a úkol do ní rovnou patří (stejně jako *Nová akce…* u akcí; obojí jde najednou). Chyba při zakládání (třeba bez připojení) se ukáže přímo v okně a nic se nezaloží. Když zadáš název kategorie,
  která už je, vybere se ta stávající (duplicita se nezaloží); je-li vyřešená, okno to vysvětlí. Jsou-li všechny kategorie vyřešené nebo žádná neexistuje, okno se otevře rovnou s novou kategorií.
  Heslo k projektu a další nastavení kategorie doplníš později v jejím okně. Praktikant a projekt kategorie zakládat nesmějí (volba se jim nenabízí).
- **Kdo je hlavní pachatel a kdo spolupachatelé** je vidět na první pohled. V seznamu mají sloupce vlastní záhlaví **Hlavní pachatel** a **Spolupachatelé**. Hlavní pachatel je avatar se
  **žlutou hvězdičkou ★** a jménem. Spolupachatelé mají vedle sebe štítek **SPOLU** a menší avatary (nejvýš tři, další jsou „+N“; po najetí myší se ukáže jméno nebo celý seznam). Když úkol nikdo nedělá,
  stojí tam „Bez pachatele“. Na nástěnce je totéž v řádku pod názvem úkolu. Na telefonu zůstane avatar s hvězdičkou a za ním „+“ a avatary spolupachatelů (jména se tam nevejdou, ale jsou v popisku
  a čtečky obrazovky je čtou jako „Hlavní pachatel: …“ a „Spolupachatelé: …“).
- **Horní lišta na telefonu je nízká.** Na úzké obrazovce zůstane nahoře jen logo, **＋ Úkol** a tlačítko **☰ Víc**; pod ním je přepínač pohledu (seznam / nástěnka) a hledání. Zbytek
  (**＋ Kategorie**, **Lidé**, **Odhlásit**, filtr pachatele a *Skrýt hotové*) se otevře klepnutím na **☰ Víc** a po použití se zase schová. Je-li zapnutý nějaký filtr, svítí na **Víc** tečka,
  ať nevypadá, že úkoly chybí. Lišta tak zabírá zhruba osminu obrazovky (dřív třetinu až polovinu) a zbytek patří úkolům. Na počítači je lišta beze změny.
- **Detail úkolu:** klik na úkol – hlavní pachatel, spolupachatelé, smrtolajna, kategorie, odkazy, popis. Změny se ukládají samy.
  Otevřený detail je v historii prohlížeče: tlačítko **Zpět** (i gesto Zpět na telefonu) ho zavře a vrátí na seznam, **Vpřed** ho otevře zase. Zavření křížkem, klikem mimo nebo Esc fungují jako dřív.
- **Odkazy:** u každého úkolu jich můžeš mít až 20 (vlastní weby, dokumenty, mapy, formuláře…). V detailu napiš adresu
  a případně název a dej *Přidat odkaz*; tužkou odkaz upravíš, křížkem odebereš. Adresa může být i bez `https://`
  (`oddiltitio.cz/grafika`). Povolené jsou jen webové adresy `http://` a `https://` – `javascript:`, `mailto:` apod.
  se odmítnou. Odkazy můžeš zadat už při vytváření nového úkolu. V seznamu a na kartě je u úkolu štítek s počtem odkazů –
  klik na něj ukáže odkazy k otevření (v nové záložce). Hledání najde úkol i podle názvu nebo adresy jeho odkazu.
  Odkazy se přidají i do popisu události v Google Kalendáři a do soukromé zprávy na Discordu o zadání úkolu.
- **Google Kalendář:** ikonka kalendáře u každého úkolu (v seznamu, na kartě i v detailu) otevře Google Kalendář
  s předvyplněnou celodenní událostí na smrtolajnu úkolu – s názvem a popisem úkolu a odkazem zpět do úkolníčku.
  Událost se uloží do kalendáře, ve kterém jsi zrovna přihlášený (osobní, pokud používáš osobní účet), stačí kliknout na *Uložit*.
  Ikonka je **neaktivní**, dokud úkol nemá smrtolajnu, dokud se ukládá a dokud má rozepsané neuložené změny;
  aktivní je až u uloženého úkolu. Nic se nenastavuje a nepotřebuje žádný přístup k tvému Google účtu.
- **Smazání kategorie:** klik na název kategorie → *Smazat kategorii…*. Když v ní jsou úkoly, vybereš, kam se přesunou,
  nebo *Smazat i úkoly* (u toho se musí **napsat potvrzovací slovo `kahlua`**, dřív se tlačítko neodemkne; slovo hlídá i server).
  Prázdnou kategorii nebo přesun úkolů potvrzovat slovem není potřeba. Slovo se mění v `assets/core.js` (`DELETE_CONFIRM_WORD`)
  a v `lib.php` (`DELETE_CONFIRM_WORD`), obě místa musí mít stejné.
- **Smazané:** smazaný úkol nebo kategorie nezmizí, ale jde do koše – v patičce tlačítko **Smazané** (s počtem). Odtud je jde
  **obnovit**, nebo smazat **navždy** (u kategorie opět se slovem). Obnovená kategorie vrátí i své úkoly a lidi zadané jen pro ni.
  Smazané úkoly se nepočítají do statistik a nepřipomínají se; vyřešené zůstávají ve statistikách vždy. Heslo k projektu
  a označení viditelnosti pro hesla se po smazání kategorie ani po obnovení nevrací.
- **Skrýt kategorii:** v úpravě kategorie (nebo ikonkou oka v jejím nadpisu) – skrytá kategorie zmizí z přehledu, úkoly se ale dál
  počítají i připomínají. Zobrazíš ji zaškrtnutím **Skryté kategorie** nahoře u filtrů. (Kategorie, kterou už nechceš
  vůbec nabízet, patří spíš mezi *vyřešené* – viz níže.)
- **Vyřešená kategorie:** v úpravě kategorie (klik na název) tlačítko **Označit jako vyřešenou** (a zase *Vrátit mezi
  nevyřešené*). Vyřešená kategorie zmizí z přehledu; zobrazíš ji zaškrtnutím **Vyřešené kategorie** nahoře u filtrů
  (vedle *Skryté kategorie*) – ukáže se pak se značkou „vyřešená“ a bez políčka pro rychlé přidání. Nenabízí se
  v seznamu kategorií při přidání nového úkolu (ani při obnově ze *Smazaných*) a **nepřipomínají se její smrtolajny**.
  Úkoly v ní zůstávají a **dál se počítají** ve statistikách. Praktikanti ani držitelé hesla k projektu ji nevidí
  (projektové heslo ukáže hlášku „projekt je vyřešený“). Správce do ní úkoly stále může přesunout ručně.
- **Promazat data:** v patičce (jen správce) tlačítko **Promazat data**. Vybereš rozsah a potvrdíš **hlavním heslem**
  (špatné heslo se počítá do limitu pokusů o přihlášení, stejně jako při přihlášení):
  1. *Jen statistiky a počítadlo* – vynuluje „Co jsme všechno napáchali“, historii splnění ve statistikách a oslavené
     milníky. Úkoly (i hotové) zůstanou, jen se už nepočítají.
  2. *Statistiky a všechny hotové úkoly* – navíc nenávratně smaže všechny splněné úkoly (i ty ze *Smazaných*).
  3. *Úplně všechny úkoly a statistiky* – smaže všechny úkoly (i nehotové) a kategorie ze *Smazaných*. Kategorie, lidé,
     hesla a nastavení zůstanou.

  Před každým promazáním se na serveru uloží záloha `data/zaloha-pred-promazanim-….sqlite` (uchovává se posledních 10
  záloh). Přímo z aplikace se smazané vrátit nedá – případně stačí záložní soubor zkopírovat zpět jako `ukolnicek.sqlite`.
- **Komentáře a zmínky:** v detailu každého úkolu je dole sekce **Komentáře**. Píšou do ní všichni, kdo úkol vidí (superadmin, vedoucí,
  praktikanti i držitelé hesla k projektu), **Ctrl + Enter** komentář odešle. Napsáním **@** se otevře našeptávač lidí (šipky + Enter / Tab, Esc ho zavře);
  zmíněnému člověku pak přijde **kopie komentáře v soukromé zprávě na Discordu** s odkazem rovnou na detail úkolu s komentáři
  (`…/#task-ID-komentare`; když není přihlášený, odkaz se po přihlášení otevře sám). Zpráva se nepošle tomu, kdo nemá Discord ID nebo má vypnuté
  DM, takže autor při odeslání uvidí, komu nepřišla. Komentář smí smazat jeho autor a superadmin (na dvě kliknutí), upravit se nedá, jen smazat a napsat znovu.
  Praktikanti a držitelé hesla k projektu zmiňují jen lidi z úkolů, které vidí. Komentáře jsou vidět každému, kdo vidí daný úkol.
  U úkolu ve výpisu je štítek s počtem komentářů.
- **Zapamatované zobrazení:** každý účet (superadmin, každý vedoucí, každý osobní praktikant, každé projektové heslo) si pamatuje svoje
  zobrazení na serveru a po dalším přihlášení (i na jiném zařízení) ho má stejné: pohled seznam / nástěnka, filtr pachatele, skrytí hotových,
  zaškrtnutí *Skryté* a *Vyřešené kategorie* a hlavně **které kategorie má sbalené a které skryté**. Skrytí a sbalení kategorie je tedy
  osobní věc, ostatním se tím nic nezmění (hodnoty uložené dřív slouží jen jako výchozí pro ty, kdo si zatím nic nenastavil). Hledání se nepamatuje.
- **Odkaz na úkol** v Discord zprávách otevře rovnou jeho detail.
- **Filtry:** podle pachatele (včetně „Bez pachatele“), hledání, skrytí hotových. Nastavení zobrazení se pamatuje u každého účtu (viz *Zapamatované zobrazení*).

## Vzhled Titio a písmo Delm

**Písmo Titio je vždy VELKÝMI písmeny.** Všechno, co je vypsané písmem `Titio` (název aplikace, nadpisy přihlášení, „PÁCHAT DOBRO“, pozdrav vedoucího,
psaný text v polích na přihlášení…), se zobrazí verzálkami; **malé zůstává jen „t“, které označuje projekty Titia** (ZMRt, HESLO PROJEKTUt).
Řeší to `assets/extra.css` (známé prvky) a navíc `assets/core.js`: najde **jakýkoli prvek, který je písmem Titio vypsaný** (i když si ho přidáš do vlastního `style.css`),
a dá mu třídu `titio-up`. Tvůj `style.css` se kvůli tomu nepřepisuje – pravidla jsou v `extra.css`, který se načítá až po něm.
- Malé „t“ projektu je v HTML značka `<sup class="proj-t">t</sup>`. Když napíšeš malé „t“ přímo do textu za aspoň dvě verzálky (`ZMRt`), zůstane také malé.
- Texty v *placeholderech* polí (šedý nápověda v prázdném poli) se převádějí na verzálky v JS, malé „t“ za verzálkami zůstane (`HESLO PROJEKTUt`).
- Popisky na přihlašovací obrazovce jsou v `assets/main.js` (`LOGIN_FIELDS`: `ph` = nápověda v poli, `label` = popisek nad ním).
- Nadpisy nad poli na úvodní obrazovce (*Osobní heslo vedoucího*, *Heslo pro praktikanty*, *Heslo k projektu*) mají **20 px**, text uvnitř polí
  (nápověda i napsané heslo) je **menší, 11 px**. U hesla k projektu je nadpis „Heslo k projektu“ a **pod ním na novém řádku** doplněk
  „které ti potutelně prozradil:a vedoucí“ ještě menším písmem (11 px). V `main.js` je to `label` (nadpis) a `sub` (doplněk, nepovinný)
  v `LOGIN_FIELDS`. Velikosti jsou v jednom bloku na konci `assets/extra.css` (`#login .login-l`, `#login .login-l .login-l-sub`,
  `#login .login-form input`), takže je kdykoli přepíšeš jedním číslem. Popup hlavního hesla a formuláře zapomenutého hesla tím dotčené nejsou.

## Rudá výstraha po odhlášení

Po kliknutí na **Odhlásit** (v menu) se uživatel odhlásí a přes přihlašovací obrazovku vyjede velká **rudá výstraha s animací**: žlutočerné
výstražné pásky, kývající se varovný trojúhelník, razítko *DEZERCE!*, text „Titio ti věřilo. Ty jsi klikl:a na Odhlásit.“ a pod ním
vyjíždějící slovo po slově zadaný text („Dibře, jak chceš, odhlášení z oddílu Titio proběhlo právě teď. Opětovné nabytí členství je možné
po vyplnění formuláře, po uvolnění čekací listiny a po zaplacení odpustku 5.000 grošů a přeříkání patnácti otčenášů v lesní modlitebně
u táborové louky.“). Přes celou obrazovku padají groše, modlitby a formuláře. Zavře se tlačítkem *Dobře, kaju se*, klávesou **Esc**,
kliknutím vedle okna, nebo samo po 24 s (to ukazuje bílý proužek dole). Dostanou ji všichni, kdo kliknou na Odhlásit (superadmin, vedoucí,
praktikant i projekt); když relace jen vyprší, výstraha se neukáže. Při nastaveném „omezeném pohybu“ v systému se zobrazí bez animací.
Kód je v `assets/specials.js` (`Specials.bye()`, text v konstantě `BYE_TEXT`, délka `BYE_MS`), vzhled na konci `assets/extra.css`
(`#bye`, `.bye-*`), napojení v `assets/main.js` u tlačítka `#btn-logout`. Kdyby se soubor `specials.js` nenačetl, odhlášení proběhne i tak, jen bez výstrahy.

Barvy, tvary a motto vycházejí z Grafického manuálu Titia: základní zelená `#1E9646`, doplňkové `#377D69`, `#E62355`,
`#F07832`, `#AFCD32`, `#FFFA00`; štítky, tlačítka a smrtolajny mají tvar **uhlíků** (nepravidelných mnohoúhelníků),
na pozadí jsou jemné **letokruhy** (`assets/letokruhy.svg`) a název nástroje má za sebou malé **T** jako označení
projektu Titia. Světlý vzhled je jediný – manuál žádný tmavý režim nemá. Barvy jsou na začátku `assets/style.css`
(proměnné `--green`, `--teal`, `--lime`…). Barvy kategorií a lidí se vybírají z palety z manuálu.

**Písmo Delm** je firemní a do úkolníčku ho nemůžu přibalit (licence). Zatím se používá volné písmo **Rubik**
(licence OFL, soubory v `assets/fonts/`), které má podobný ráz. Až budeš mít soubory Delmu, nahraj je do `assets/fonts/`
pojmenované třeba `Delm.woff2` (běžný řez), `Delm-Bold.woff2`, `Delm-Extrabold.woff2` (lze i `.woff`, `.ttf`, `.otf`;
další váhy `Medium`, `Semibold`, `Black`…). Použijí se samy, nic dalšího nastavovat nemusíš. Soubory ve formátu
`.ttf`/`.otf` jde i převést na `.woff2` (menší a rychlejší).

## Oslava po splnění úkolu

Kdo úkol odklikne jako hotový, uvidí na pár vteřin přes celou obrazovku kartu s hláškou a animací (konfety v podobě
uhlíků, táborák, ohňostroj, balónky, zvířátka, srdce, hvězdy…). Variací je **79** (hlášky v `assets/hlasky.js`),
losují se tak, aby se v jednom kole žádná neopakovala. Kliknutím se oslava zavře dřív; při zapnutém „omezení pohybu“
v systému se zobrazí jen klidná karta bez částic. Při vrácení úkolu na nehotový se nic nepřehrává.

**Zatržítko neposílá překlepy.** Obrazovka se po klepnutí na zatržítko změní hned, ale na server (a tím i na Discord) odejde **jen ustálený výsledek**,
zhruba po třičtvrtě vteřině. Dvojité klepnutí, překlepnutí nebo „zaškrtnout a hned odškrtnout“ proto **neodešle nic**: úkol zůstane, jak byl,
a nikomu nepřijde zpráva „Tvůj úkol je zase nevyřešený, vrátil:a ho …“, přestože ho nikdo nevracel (dřív se každé klepnutí poslalo zvlášť:
dvojklepnutí na hotový úkol ho vrátilo a hned zase splnilo, výsledek byl splněný, ale Discord oznámil vrácení i nové splnění).
Totéž platí pro frontu offline změn: několik změn „hotovo / nehotovo“ téhož úkolu se sloučí do poslední. Kdo zavře stránku nebo přepne aplikaci
dřív, než se změna odeslala, odešle ji aplikace hned při skrytí stránky. Skutečné vrácení (jedno klepnutí na hotový úkol, tlačítko *Znovu otevřít*
na Discordu) funguje jako dřív a zapíše se do historie úkolu i se jménem toho, kdo to udělal.

**Vrácení hotového úkolu se potvrdí a dá se dohledat.** Vrácení úkolu mezi nehotové pošle na Discord zprávu všem řešitelům i do kanálu, proto se aplikace
u úkolu, který je splněný **déle než 3 minuty**, předem zeptá „Vrátit úkol … mezi nehotové?“ (omyl, klepnutí vedle nebo posun seznamu pod prstem
tak nic nepošle). Čerstvě splněný úkol jde vzít zpět bez ptaní, splnění se neptá nikdy. Zpráva o vrácení má navíc drobným písmem pod textem
**kdy se úkol vrátil, kdy byl předtím splněn a odkud změna přišla** (např. `13. 12. 2026, 14:41 · splněno 13. 12. 2026, 14:35 · z aplikace (Android, Chrome)`,
`… · z fronty offline změn (zadáno 12. 12. 2026, 08:15)` nebo `… · tlačítkem na Discordu`). Stejný údaj včetně hrubého označení zařízení
(systém a prohlížeč, nic dalšího) je i v **historii úkolu** u řádků „splněno“ a „znovu otevřeno“. Kdyby někomu přišla zpráva o vrácení, které prý
nikdo neudělal, stačí se podívat do historie úkolu a na čas ve zprávě: je z nich vidět, zda to přišlo z aplikace, z offline fronty (a kdy ji člověk zadal),
nebo z Discordu. Jméno u kliknutí na Discordu se bere od člověka, který je u úkolu hlavním pachatelem / spolupachatelem; teprve když takový není,
od prvního člověka se stejným Discord ID (dřív se vzal vždy první v seznamu, i kdyby s úkolem nic společného neměl).

Oslava se spouští **hned po kliknutí** (nečeká na odpověď serveru). Skripty s hláškami (`celebrate.js`, `hlasky.js`)
se dotahují předem; kdyby se přesto nenačetly, ukáže se aspoň prostý toast „Splněno“ a do konzole prohlížeče se zapíše,
co se pokazilo. Kdyby seznam hlášek byl prázdný nebo poškozený, použije se vestavěná záložní sada hlášek.

Další hlášku přidáš na konec seznamu `HLASKY` v `assets/hlasky.js`, třeba:

```js
{ t: 'Zdar a zase zdar!', s: '„{ukol}“ je v pytli.', fx: 'confetti' },
```

`t` je velká hláška, `s` malý řádek pod ní (`{ukol}` se nahradí názvem úkolu), `fx` druh animace
(`confetti`, `cannons`, `fireworks`, `balloons`, `leaves`, `embers`, `stars`, `rain`, `critter`, `hearts`, `snow`, `pop`),
volitelně `e` (emoji v animaci) a `c` (vlastní barvy).

## Hlášky a vláček

Kromě oslav výše umí úkolníček tři drobné žertíky (texty jsou v `assets/specials.js`):

- **Vláček:** kdo splní svůj **1000. úkol** (jako hlavní pachatel i spolupachatel), tomu přes obrazovku zleva doprostřed
  přijede malý vláček, zastaví, v komiksové bublině řekne **„Smrdíš, zmrde.“** a odjede doprava.
- **„Je deset hodin?!“** – kdo úkol **splní nebo nově přidá mezi 21:50 a 22:10** (podle času serveru), dostane tuhle hlášku
  místo náhodné oslavy.
- **„Práce is comin' end ájem not giving it bikóz áj dont hev tajm on it!“** – když se v kategorii **poprvé** přiřadí někomu
  úkol jako hlavnímu pachateli.

Vše se zobrazuje postupně (nikdy dvě naráz) a při systémovém „omezení pohybu“ se vláček neanimuje. Pro vyzkoušení času lze na
serveru nastavit proměnnou prostředí `UKOLNICEK_FAKE_TIME=21:55` (jen pro testování, v běžném provozu ji nenastavuj).

## „Kdo jsi?“ při úplně prvním přihlášení

Když se někdo přihlásí **úplně poprvé**, před čímkoli dalším se objeví tmavé okno s jedinou otázkou **„KDO JSI?“** a polem pro odpověď.
Okno nejde zavřít (ani Esc, ani klikem vedle), dokud člověk neodpoví; Enter odpověď odešle, Shift+Enter udělá nový řádek.
Po odpovědi vyjede hláška **„Tak to jsi borec! Hodně vysoko míříš! Hodně budeš někde!“** (🚀) a **už nikdy víc se neukáže**.
U vedoucího přijde osobní pozdrav až po otázce a hlášce.

### Kam se odpovědi zapisují

Každá odpověď se připíše na konec **textového souboru na serveru `data/kdo-jsi.txt`**. Složka `data/` je z webu zavřená, soubor si
stáhneš přes FTP a otevřeš v obyčejném editoru (je v UTF-8). Jeden záznam vypadá takhle:

```
[27. 11. 2026, 14:05] Opičák (vedoucí)
  Medvěd, co hlídá les.
  A taky trochu vlk.

[27. 11. 2026, 14:20] Anežka (praktikant)
  Praktikantka z lesa.
```

V hranatých závorkách je datum a čas (`DD. MM. YYYY, HH:MM`), potom jméno účtu a jeho role (superadmin, vedoucí, praktikant, heslo k projektu).
U společného hesla praktikantů je jméno jen „Praktikant“ a u hesla k projektu název projektu, protože tam není jeden konkrétní člověk.
Odpověď má nejvýš 500 znaků, další řádky odpovědi jsou odsazené (nikdo si tak nepodvrhne falešný záznam) a zapíše se **jen první odpověď účtu**.

* Pod polem v okně stojí **„Odpověď se zapíše do textového souboru na serveru. Přečte si ji správce úkolníčku.“**, takže každý ví, co se s odpovědí stane.
  Když zápis vypneš (níže), okno místo toho napíše, že se odpověď nikam neukládá.
* Soubor je jen textový a **není v databázi**, takže ho záloha `ukolnicek.sqlite` neobsahuje. Stahuj ho zvlášť, a když ho nepotřebuješ, smaž ho nebo vyprázdni
  (aplikace ho podle potřeby zase založí). Jsou to osobní odpovědi lidí, nenechávej ho ležet všude.
* Kdyby se zápis nepovedl (soubor nejde vytvořit nebo je jen ke čtení), účet se **neoznačí** jako odpovězený a odpověď počká v prohlížeči;
  odešle se při dalším přihlášení a otázka se kvůli tomu znovu nepokládá. Příčinu uvidíš v chybovém logu PHP („odpověď na „Kdo jsi?“ se nepodařilo zapsat“),
  obvykle stačí práva k zápisu do složky `data/`.
* Jiný soubor nebo složka: v `config.php` `'first_login_answers_file' => 'data/jiny-soubor.txt'` (relativně k aplikaci, nebo celá cesta). Prázdný řetězec `''` zápis vypne.
* Kdo na otázku odpověděl:a už v předchozí verzi (odpovědi se tehdy neukládaly), se znovu neptá a jeho odpověď v souboru nebude.

Kdo je „člověk“, který se přihlašuje poprvé:

| Přihlášení | Jak se pozná, že už odpověděl |
|---|---|
| vedoucí (osobní heslo) | na serveru, u jeho účtu (platí v každém prohlížeči) |
| osobní účet praktikanta | na serveru, u jeho účtu |
| superadmin (hlavní heslo) | na serveru, jednou za celou aplikaci |
| společné heslo praktikantů, heslo k projektu | v **prohlížeči** (každý prohlížeč = nový člověk; bez paměti prohlížeče se neptáme) |

**Po nahrání této verze se zeptá úplně všech**, každého jednou: vedoucích, osobních praktikantů i superadmina, a to i těch, kdo se přihlásili
už dřív nebo kdo odpověděli v předchozí verzi. Při prvním požadavku po nahrání se na serveru **jednou** (značka `intro_v2` v tabulce `meta`) všem
vynuluje „odpověděl:a“ a prohlížeče si nový záznam pod novým klíčem (`zmrt-kdo-jsi2:…`), takže starý záznam z minulé verze nikoho neuchrání.
Po odpovědi už se nikdo neptá nikdy víc a **každý nově založený účet** se zeptá při svém prvním přihlášení. U společných hesel (praktikanti,
projekt) se, jak je uvedeno výše, ptá každý prohlížeč zvlášť. Kdo se při povinné změně hesla po obnově přihlásí poprvé, dostane otázku
až po zvolení nového hesla.
Chceš někomu otázku zopakovat: `UPDATE leaders SET intro_done = 0 WHERE id = …;`
(vedoucí), `UPDATE prak_accounts SET intro_done = 0 WHERE id = …;` (praktikant) nebo `DELETE FROM meta WHERE k = 'super_intro_done';`
(superadmin); v prohlížeči, ve kterém už odpověděl:a, je potřeba ještě smazat údaje stránky (jinak si prohlížeč odpověď pamatuje a otázku nezopakuje); u společných hesel stačí právě to. V `config.php` jde celá věc vypnout: `'first_login_question' => false`.
Kód je v `assets/specials.js` (`Specials.whoAmI`, text hlášky v `WHO_REPLY`), napojení v `assets/main.js` (`maybeIntro` v `boot()`),
vzhled na konci `assets/extra.css` (`#intro`, `.intro-*`) a server v `lib.php` (`intro_pending`, `intro_mark`, `intro_log`) a `api.php` (`intro_done`).

## Nirvána

Skrytý easter egg: klikni v patičce na drobný **měsíc** (nebo kdekoli mimo políčka napiš **nirvana**). Přes stránku se
rozsvítí snová noční scéna, **hraje z ní jen zvuk** skladby z YouTube (<https://www.youtube.com/watch?v=N7Gu9BwNGTg>)
a pomalu v ní plují **všechny vyřešené úkoly od začátku do dneška**. Video se **nezobrazuje** – přehrávač YouTube je
schovaný mimo obrazovku a je vidět jen tlačítko pro pozastavení a znovu spuštění hudby. Zavře se tlačítkem nebo Esc
(hudba se zastaví). Pod tlačítkem pauzy je pro jistotu odkaz „Nehraje hudba? Otevřít na YouTube“. Pokud YouTube vložení
nepovolí nebo je skladba nedostupná, ukáže se místo tlačítka pauzy hláška a odkaz na otevření skladby v nové záložce,
scéna s úkoly zůstane. Praktikantům a držitelům hesla k projektu se Nirvána nenabízí (ikonka měsíce ani zvuk milníků
v patičce se jim neukazují).

> Pozor: skryté přehrávání videa je na hraně podmínek služby YouTube, které chtějí, aby vložený přehrávač zůstal
> viditelný. Technicky to funguje (přehrávač je jen mimo obrazovku), ale prohlížeč může automatické přehrání bez
> předchozího kliknutí zablokovat a YouTube může způsob přehrávání jednou omezit – v tom případě pomůže tlačítko
> „Pustit hudbu“ nebo odkaz na YouTube. Vlastní zvukový soubor by bylo čistší řešení; dá se doplnit do `assets/nirvana.js`.

## Stav, red flag, podúkoly, opakování, historie, šablony

V detailu úkolu (klik na úkol) přibylo:

- **Páchání dobra probíhá** – stav mezi „otevřeno“ a „hotovo“. Zapneš přepínačem v detailu nebo tlačítkem přímo na kartě; na kartě se pak
  ukáže štítek v designu Titia (oranžová stuha s písmem Titio, žlutá uhlíková tečka) a úkol je zvýrazněný. V detailu je přepínač stejného vzhledu. Může ho měnit každý, kdo smí úkol upravovat. Nahoře u filtrů je zaškrtávátko **Páchání dobra probíhá**
  (ukáže jen rozdělané úkoly). Splněný úkol o stav přijde.
- **Red flag** (velmi důležitý úkol) – přepínač v detailu; úkol se zvýrazní červeně s 🚩, filtr **Red flag** nahoře ukáže jen je.
  Vidí ho všichni, kdo úkol vidí, **mění ho jen superadmin a vedoucí**. Red flag úkoly se se smrtolajnou samy zapisují do společného
  kalendáře (viz *Kalendáře*).
- **Podúkoly (odškrtávací seznam)** – v detailu pod popisem. Napiš text a Enter (pole zůstane aktivní, můžeš psát další). Do pole jde
  **vložit celý seznam** (každý řádek jeden podúkol, odrážky `-`, `*`, `1.`, `[ ]` se odříznou). Klik na text podúkol přepíše (Enter uloží, Esc zruší),
  zaškrtnutí ho odškrtne, křížek smaže. **Pořadí podúkolů se mění přetažením nahoru a dolů:** chyť ho za úchyt ⋮⋮ vlevo od zaškrtávátka a pusť na novém místě
  (ostatní řádky ti uhnou, u okraje detailu se obsah sám posouvá). Na **telefonu** se tahá prstem za úchyt (je větší) a zbytek řádku dál normálně rolují stránku;
  klávesnicí fokus na úchyt a šipky ↑ ↓. Esc tažení zruší. Pořadí se uloží hned, platí pro všechny a zapíše se do historie změn (*podúkol přesunut*).
  Podúkol může mít **až 1000 znaků** (delší zadání se vejde; pole i přepisování rostou podle textu). **Na telefonu** má pole vedle sebe tlačítko **Přidat**, a protože klávesnice telefonu často
  Enter neposílá jako odeslání, funguje i Enter (na klávesnici je „Odeslat“) a text se nikdy neztratí: když odeslání selže, vrátí se do pole. Rozepsaný podúkol se drží i po zavření detailu.
  Úkol může mít až 50 podúkolů. Na kartě je štítek `3/5` a v detailu ukazatel průběhu.
  Podúkoly smí upravovat každý, kdo úkol vidí a smí do něj zasahovat (tedy i praktikanti a držitelé hesla k projektu). Podúkoly nic nemění na tom, kdy je úkol hotový.
- **Fotky** – v detailu pod podúkoly, tlačítko **＋ Přidat fotku**. Na **telefonu** nabídne foťák nebo galerii (jde vybrat víc fotek najednou); na počítači jde vybrat soubor,
  **přetáhnout** ho na část *Fotky*, nebo **vložit ze schránky** (Ctrl+V, třeba snímek obrazovky). Fotka se ještě v prohlížeči **zmenší** (delší strana nejvýš 1920 px, JPEG),
  takže se z telefonu neposílají desítky MB a funguje i HEIC z iPhonu; server ji zkontroluje (musí to být opravdu obrázek), znovu zmenší a **smaže z ní skrytá data** (třeba GPS polohu z EXIFu).
  Klepnutím na náhled se fotka zvětší: šipkami (nebo tažením prstem) se listuje, **Smazat** ji odstraní (po potvrzení, nejde vrátit), **Otevřít zvlášť** ji ukáže v novém panelu.
  Fotek může být u úkolu nejvýš 12. U karty úkolu je štítek s počtem fotek. Fotky smí přidávat a mazat každý, kdo úkol vidí (i praktikanti a držitelé hesla k projektu), změny jsou v historii úkolu.
  Fotky **potřebují připojení k internetu** (offline fronta je neumí odložit; aplikace to napíše). Soubory leží v `data/photos/` (složka je zavřená pro web a `.htaccess` si vytvoří sama; fotky se dají stáhnout jen přes přihlášení).
  **Do zálohy databáze se nedostanou** (záloha `ukolnicek.sqlite` obsahuje jen seznam fotek), takže při stěhování nebo zálohování přes FTP stáhni i složku `data/photos/`. Úkol smazaný navždy (nebo *Promazat data*) o své fotky přijde.
  Největší povolená fotka je výchozí 8 MB (`photo_max_mb` v `config.php`); nahrání může omezit i server (`upload_max_filesize`, `post_max_size` v PHP; zmenšená fotka má ale obvykle jen stovky kB).
- **Opakování** (jen superadmin a vedoucí) – v detailu *Opakovat*: každý den, týden, 2 týdny, měsíc, 3 měsíce, rok, nebo *Vlastní…* (každých N dní / týdnů / měsíců / let,
  nejvýš 365). Opakování potřebuje **smrtolajnu**; bez ní je výběr vypnutý. Když úkol **splníš**, hned vznikne další se stejným názvem, popisem, lidmi, odkazy,
  podúkoly (neodškrtnutými), red flagem a stavem *páchání dobra probíhá* vypnutým; **nová smrtolajna je nejbližší termín řady po té původní, který už není v minulosti**
  (zmeškané termíny se tedy nepřeskakují po jednom, ale přeskočí se rovnou na budoucí). Měsíce a roky drží původní den (31. → v kratším měsíci poslední den).
  O novém úkolu se dozvíš z hlášky po splnění a z historie. Když splnění vrátíš (*odškrtnout*), a nový úkol je zatím nedotčený, **zase zmizí**.
  Opakování se nespustí, když úkol leží ve vyřešené nebo smazané kategorii. Do kanálu na Discordu přijde o novém opakovaném úkolu běžná zpráva o zadání.
- **Historie změn** (jen superadmin a vedoucí) – rozbalovací sekce *Historie změn* dole v detailu: kdo, kdy (DD. MM. YYYY, HH:MM) a co změnil
  (název, pachatelé, smrtolajna, kategorie, stav, red flag, opakování, podúkoly, odkazy, splnění, obnovení…). Ukazuje se 200 nejnovějších záznamů, u úkolu se drží
  nejvýš 300. Úkol smazaný **navždy** o historii i podúkoly přijde. Záznamy jsou psané bez rodu, ať sedí všem.
- **Šablony úkolů** (jen superadmin a vedoucí) – v patičce **Šablony**, nebo v detailu úkolu **Uložit jako šablonu**. Šablona si pamatuje název, popis, podúkoly,
  odkazy, red flag, opakování a **smrtolajnu** (i s nepovinným **časem**). **Název šablony je zároveň název úkolu** (jedno pole). Při zakládání nové šablony jde do pole napsat
  **víc názvů, každý na svůj řádek**: vznikne tolik šablon (opakovaných úkolů) se stejným popisem, opakováním a smrtolajnou, kolik je řádků (prázdné řádky a opakované názvy se přeskočí;
  celkem může být šablon 60). V okně *Nový úkol* vybereš šablonu nahoře a vyplní se; úkol se vytvoří
  jako běžný (a v historii je vidět, z jaké šablony vznikl). Šablon může být až 60, jdou upravit i smazat. Smrtolajnu šablona umí dvojím způsobem
  (vybíráš v editoru šablony, jedno vylučuje druhé):
  - **za X dní od vytvoření** úkolu (jako dřív);
  - **ke konkrétnímu datu v časovém bloku opakování**: u opakování *každý rok* zadáš den a měsíc (třeba **30. 9.** u úkolu „Nábor dětí“), u *každý měsíc* den v měsíci
    (29.–31. se v kratším měsíci posune na poslední den), u *každý týden* den v týdnu. Nový úkol dostane **nejbližší takové datum od dneška** a po splnění
    vznikne další opakování **zase na stejné datum** (30. 9. → 30. 9. příštího roku), ne „za X dní od splnění“. Pro opakování po dnech se pevné datum nenabízí
    (nemá smysl) a bez opakování znamená den a měsíc nejbližší výskyt (letos, nebo příští rok, když už letos minul). 29. 2. se v nepřestupném roce posune na 28. 2.
    Opakování i pevné datum se přenesou z šablony do úkolu, takže další ročníky drží rytmus samy.

## Šablony celých kategorií (opakované kategorie s opakovanými úkoly)

Co se každý rok opakuje celé (třeba **tábor**: ohlášení hygienikům, rozeslání přihlášek, vyúčtování…), je pro šablonu **celé kategorie**. Najdeš ji v patičce **Šablony**
(záložka *Celé kategorie*) nebo tlačítkem **Uložit jako šablonu kategorie** v nastavení kategorie, které z úkolů už existující kategorie vyrobí návrh šablony (smrtolajny se zapamatují jako den a měsíc). Šablona kategorie má:

- **název kategorie** a barvu; v názvu jde použít **`{rok}`** (třeba „Tábor {rok}“) a doplní se rok smrtolajen vytvářené kategorie (rok poslední smrtolajny v šabloně);
- **seznam úkolů**: název, popis, podúkoly, red flag, hlavní pachatel (jen z lidí, kteří se v kategorii nabízejí; jinak se úkol založí bez pachatele, bez hlášky),
  **smrtolajna ke konkrétnímu dni v roce** (den a měsíc) nebo za X dní od založení, a vlastní opakování úkolu (týdně / měsíčně / ročně; ročně jen když se kategorie sama neopakuje, ať se úkoly nezdvojují);
- **zakládání celé kategorie**: ručně (tlačítkem *Založit teď*) nebo **automaticky každý rok, každého půl roku, každé 3 měsíce, každý měsíc (nebo vlastně po N měsících či letech) v zadaný den** (*Zakládání kategorie: samo, každý rok* a *Založit dne: 1. října*). Úkolník ji pak sám založí
  při nejbližší kontrole (cron nebo první průchod po změně či přihlášení), pošle do kanálu shrnutí a každému hlavnímu pachateli soukromou zprávu s jeho úkoly.

Datum každého úkolu je **první výskyt dne a měsíce od dne založení** (u automatiky od naplánovaného dne), takže „30. 9.“ založené v říjnu znamená 30. 9. příštího roku.
Úkolník **nezaloží kategorii dvakrát**: když už kategorie stejného názvu (bez ohledu na velikost písmen) existuje, automatické založení se přeskočí a ruční řekne proč.
Ruční *Založit teď* posun automatiky nemění. Šablon kategorií jde mít až 30 (každá až 80 úkolů); vznikají z nich běžné kategorie, které pak můžeš dál upravovat. Šablony kategorií, jejich spuštění a změny
smí dělat jen superadmin a vedoucí (praktikanti a projektová hesla je nevidí).

## Čeká na někoho

V detailu úkolu je pole **Čeká se na** (na koho nebo na co: „odpověď od majitele tábořiště“), v designu Titia (tyrkysová uhlíková plocha, písmo Titio). Úkol pak dostane na kartě, v seznamu i v *Moje úkoly* štítek **ČEKÁ SE NA …** s tím, na co se čeká.
Můžeš zadat **kdy se připomenout** (za 3 dny, za týden, za 14 dní nebo vlastní datum). V ten den (od `reminder_hour`) dostane pachatel a spolupachatelé soukromou zprávu
„Čekání skončilo“ a do společného kanálu přijde krátký řádek; jednou, ne opakovaně. Čekání lze prodloužit novým datem, zrušit smazáním textu; **splněný úkol už nečeká**.
Čekání není stav „hotovo“ ani nic nemění na smrtolajně. Změny jsou v historii úkolu.
**Čeká se na** se dá spojit se stavem **páchání dobra probíhá**: úkol, na který se čeká, může být zároveň rozdělaný (jedno druhé nevypíná; vypne je teprve splnění).

## Akce, balíčky úkolů a roční přehled

V patičce **Akce** (superadmin a vedoucí). **Akce** je tábor, víkendovka nebo jiná událost s datem od–do (a volitelně kategorií, poznámkou a hlavním pachatelem úkolů).
Úkoly se k ní **navážou podle data akce**: když akci posuneš, úkolník nabídne přepínač **posunout i smrtolajny úkolů**, a posune nedokončené úkoly z balíčku (úkoly, kterým jsi smrtolajnu změnil ručně, se nepřepisují; posun je v historii úkolu).

- **Balíček úkolů** je seznam úkolů s časem **před nebo po začátku či konci akce** („−30 dní od začátku“, „+7 dní od konce“). Při zakládání akce vybereš balíček, vidíš náhled
  úkolů s datem a potvrdíš; vznikne celý seznam najednou (až 60 úkolů). Balíčky se spravují v okně *Akce → Balíčky úkolů* (až 20, každý až 60 položek a 15 podúkolů u položky).
- Dva balíčky jsou **předpřipravené jako vzor**: **Letní tábor** a **Víkendovka**. Jsou jen výchozí seznam; uprav je podle sebe nebo smaž. V Letním táboře je mimo jiné
  **ohlášení akce krajské hygienické stanici** (−30 dní, red flag), zdravotník, posudky, rozbor vody, vyúčtování a vyhodnocení. Texty vycházejí z podkladů hygienické stanice
  z roku 2022 (zotavovací akce se ohlašuje nejpozději měsíc předem apod.). **Pravidla se mění, před použitím si je ověř**; úkolník nenahrazuje právní ani hygienické poradenství.
- **Roční časová osa** v okně *Akce*: každá akce je pruh podle data, kolem něj je pásmo přípravy a doznívání (od první do poslední smrtolajny), vyplněná část ukazuje hotové úkoly,
  červené číslo úkoly po smrtolajně a svislá čára dnešek. Šipkami se přepínají roky; na telefonu se osa sama posune k první akci nebo ke dnešku. Pod osou je tabulka akcí (kdy, kolik úkolů je hotových, kolik po smrtolajně, hlavní pachatel).
- **Detail akce**: úkoly akce seřazené podle smrtolajny (s hotovými, zpožděnými, ⏳ čekáním a pachatelem), ukazatel průběhu, tlačítka *Upravit*, *Přidat úkoly* (hromadně, viz *Zápis ze schůzky*) a *Smazat akci* (úkolník se zeptá, zda smazat i nehotové úkoly akce; hotové zůstávají).
- **Vyhodnocení po akci**: po skončení akce se v jejím okně vyplní *Co se povedlo* a *Co příště*. Když někdo zakládá akci, která se **podobá dřívější akci s vyplněným vyhodnocením**,
  hned pod názvem mu **vyskočí upozornění** s tím, co se tehdy povedlo a co příště udělat jinak. Podobnost se pozná podle **balíčku úkolů** nebo **názvu**: nevadí jiný rok, velikost písmen, chybějící
  diakritika, zkratka („Podz. výprava“, „Podzimka“), jiný tvar slova („Silvestr“ / „Silvestrovská výprava“), překlep ani rozdělené či slepené slovo. Upozornění se objevuje při psaní názvu
  (i při založení nové akce z okna úkolu nebo zápisu ze schůzky), ukazuje až 4 nejnovější akce, u každé důvod shody a texty vyhodnocení, a v detailu akce zůstává *Z minula*. Slouží jen k informaci, nic nebrání akci založit. U skončené akce bez vyhodnocení je v přehledu štítek *chybí vyhodnocení*. V balíčku Letní tábor je k tomu i úkol „Vyhodnocení akce“ týden po konci tábora (odškrtáváš ho sám:a).
- Po smazání akce se úkoly od ní jen odpojí (nebo jdou do koše, když to potvrdíš).

U úkolu, který patří k akci, je v detailu štítek akce (vidí ho jen superadmin a vedoucí).

**Výběr akce u úkolu** (nový úkol, detail úkolu, zápis ze schůzky) je přehledný i při spoustě akcí: nabízí se **proběhlé v posledních 30 dnech a budoucí** akce a starší jsou skryté
(v seznamu *Akce* se stejně schovají do sbalené části *Proběhlé akce*). Starší akci najdeš **hledáním** v poli výběru (od 10 akcí výš se hledání objeví samo). Při zakládání úkolu
(i v zápisu ze schůzky) jde rovnou zvolit **Nová akce…**: vyplníš název a datum, akce se založí těsně před úkolem a úkol se k ní naváže.

**Úkoly jedné akce na nástěnce (filtr „Akce“).** Mezi filtry nahoře je výběr **Akce** (jen pro superadmina a vedoucí; bez akcí se neukazuje). Nabízí *Všechny akce*, *Bez akce* a každou akci s postupem
(„Letní tábor (5/12)“, seskupené: chystané a probíhající, nedávno skončené, starší po letech). Filtr se skládá s ostatními (pachatel, *Skrýt hotové*, hledání…) a pamatuje se u účtu stejně jako ony.
Když vybereš konkrétní akci, nahoře se objeví **pruh akce**: název, termín („začíná za 60 dní“, „právě probíhá“), hlavní pachatel, ukazatel postupu („5 z 12 úkolů hotovo, 2 po smrtolajně“) a tlačítka
**Detail akce**, **＋ Úkol do akce** (nový úkol má akci rovnou vybranou) a **✕ Všechny úkoly** (filtr se vypne). Zmínky a „Moje úkoly“ se v akci schovají a ukážou se jen kategorie, ve kterých akce úkoly má
(úkoly ve skrytých nebo vyřešených kategoriích pruh připomene a ukážou se po zaškrtnutí *Skryté* / *Vyřešené kategorie*). **Rychlé přidání úkolu** v kategorii pak zakládá úkol rovnou v té akci.
Do akce se dostaneš i **kliknutím na štítek akce** u úkolu nebo tlačítkem **Úkoly na nástěnce** v detailu akce. Smaže-li se zobrazená akce, filtr se sám vypne.

## Jednorázový import úkolů z CSV

V nastavení kategorie (**⋯** u názvu kategorie) je vedle tlačítka *Označit jako vyřešenou* malá ikonka **📥**. Otevře průvodce, který jednorázově vloží úkoly ze souboru CSV
(z Excelu, Google tabulky, Asany, z výstupu jiného programu) **do té kategorie**. Smí to superadmin a vedoucí; praktikant a heslo k projektu ikonku nemají.

1. **Soubor nebo text.** Vybereš soubor (`.csv`, `.tsv`, `.txt`, i ten, který máš v příloze či na ploše), nebo vložíš text rovnou do pole. Soubor se čte přímo v prohlížeči. Pozná se **kódování** (UTF-8 i s BOM, UTF-16, jinak se
   předpokládá Windows-1250 z českého Excelu, na to tě průvodce upozorní), **oddělovač** (středník, čárka, tabulátor, svislítko; řádek `sep=;` z Excelu také) a uvozovky včetně víceřádkových buněk.
2. **Sloupce.** Podle záhlaví se samy přiřadí: *Název úkolu*, *Řešitel* (hlavní pachatel), *Spoluřešitelé* (spolupachatelé; víc jmen oddělených středníkem, čárkou, lomítkem nebo „a“), *Deadline* (smrtolajna), *Popis*, *Zdroj* (připíše se na konec popisu jako
   „Zdroj: …“) a *Hotovo* (jako hotový se bere každá neprázdná buňka kromě „ne“, „no“, „n“, „0“, „false“, „nepravda“ a „-“; viz *Jak úkoly nahrát* níže). Co se nepozná (třeba „Typ termínu“), se nepoužije. Kterýkoli sloupec jde přehodit; jedna role patří vždy jednomu sloupci. Bez záhlaví
   je název první sloupec. Termín jde ve tvaru `2027-05-01`, `1. 5. 2027`, `1.5.27` nebo `1/5/2027` (i s časem za datem). Co se přečíst nedá, se nahlásí a úkol vznikne bez termínu.
3. **Lidé.** Jména z CSV se spárují s lidmi v úkolníčku: přesná shoda, nebo jediný člověk, který má to jméno jako slovo („Šárka“ ↔ „Šárka Nováková“, „Opičák“ ↔ „Ondřej „Opičák“ Turek“). Co se nespáruje, můžeš ručně přiřadit k někomu z nabídky, jinak se
   úkol založí bez něj. **Nikdo nový se nezakládá.** Člověk, který se v té kategorii nenabízí, se také vynechá (a v hlášení je to vidět).
4. **Náhled a volby.** Před vložením vidíš počet úkolů a prvních 8 řádků a hlášení o všem, co se přeskočí nebo změní. Volby:
   - **Jak úkoly nahrát**: *Jako nehotové* (výchozí; řádky s „ano“ ve sloupci Hotovo se přeskočí), *Všechny jako hotové*, nebo *Podle sloupce Hotovo* (vybere se samo, když sloupec v souboru je).
     **Hotové úkoly dostanou jako datum splnění svou smrtolajnu** (v 12:00 toho dne), smrtolajna u nich zůstává. Když smrtolajna chybí nebo je v budoucnosti, použije se dnešek (splnit jde jen zpětně; průvodce to před vložením napíše).
     Hotové úkoly se započítají do **statistik a osobních milníků** (podle data splnění), ale **bez oslav, zpráv na Discordu a připomínek**. U hotových úkolů smí vedoucí uvést i člověka, který se zrovna nenabízí.
     *Vrátit import* je z statistik zase odečte.
   - **Přeskočit úkoly, které v kategorii už jsou** (stejný název, bez ohledu na velikost písmen a mezery; platí i pro duplicity uvnitř souboru). Výchozí je zapnuto, takže import téhož souboru podruhé nic nezdvojí.
   - **Termíny, které už uplynuly, nepřebírat** (výchozí zapnuto, nabídne se jen když nějaké jsou): úkol vznikne bez termínu a původní termín se připíše do popisu („Původní termín z importu: 30. 06. 2026“). Když volbu vypneš, úkoly
     vzniknou rovnou po smrtolajně (červeně); **připomínky se u nich hned nerozešlou**, jen se pak opakují jako u každého úkolu po smrtolajně.
   - **Poslat pachatelům oznámení o přiřazení (Discord)**: výchozí je **vypnuto**, aby import stovek úkolů nezaplavil lidi zprávami. Jde zapnout nejvýš u 40 úkolů s pachateli najednou.
   - **Přiřadit k akci** (nepovinné): všechny importované úkoly se naváží na vybranou, nebo rovnou novou akci.
   - Název delší než 300 znaků se v názvu zkrátí a celé znění se připíše na začátek popisu.
5. **Import** je jedna transakce: buď se vloží všechno, nebo nic. Najednou jde nejvýš **1000 úkolů** (větší soubor rozděl). Úkoly přibudou na konec kategorie, v historii každého stojí „úkol založen importem z CSV (název souboru)“.
   Po importu je tlačítko **Vrátit import**: úkoly přejdou do **Smazané** (odtud jdou obnovit). Nehotové úkoly, které mezitím někdo odškrtl, se při vrácení nechají; hotové úkoly z importu se vrátí vždy, pokud je mezitím nikdo neotevřel a znovu nesplnil.

Import nezakládá opakování, podúkoly ani odkazy, a nic nepřepisuje: existující úkoly se nemění.

## Zápis ze schůzky → seznam úkolů

Patička **Zápis** (superadmin a vedoucí). Vlož text zápisu, třeba odrážky z Google dokumentu, a **Rozebrat text**. Úkolník v každém řádku pozná:

- **pachatele**: „Honza: objednat autobus“, „… (Káča)“, „… – Honza“, „… pro Honzu“ nebo „@Honza“; jména se poznají i v pádech („Honzovi“). Víc jmen („Honza, Káča“ nebo „Honza a Káča“): první je hlavní pachatel, ostatní spolupachatelé. Neznámé nebo nejednoznačné jméno zůstane v názvu úkolu;
- **smrtolajnu**: „do 15. 3.“ (i s rokem), „do 15. března“, „2027-03-15“, „dnes / zítra / pozítří“, „za 3 dny“, „za 2 týdny“, „za měsíc“, „příští týden“ nebo den v týdnu („do pátku“, nejbližší takový den v budoucnu); po rozebrání ji uvidíš a opravíš;
- **red flag**: vykřičník na začátku nebo 🚩.

Pak vidíš seznam všech rozpoznaných úkolů; každý odškrtneš, přejmenuješ nebo mu změníš pachatele, datum i red flag, vybereš kategorii (a případně akci) a **Založit úkoly** založí
najednou až 60 úkolů. Pachatel, který se ve vybrané kategorii nenabízí, je v řádku označený a úkol se založí bez něj. Nic se neposílá, dokud nepotvrdíš; po založení běžné notifikace jako
u ručně zadaných úkolů. Dá se použít i pro **Přidat úkoly** v okně akce.

## Předání agendy

Patička **Předání** (superadmin a vedoucí): když někdo odchází, nebo má málo času. Vybereš člověka, kterému se úkoly berou, a komu je předáš: **všechny nehotové najednou jednomu člověku**
(*Předat všechno jemu*), nebo každý úkol zvlášť. Kdo byl hlavní pachatel, přestane jím být a převezme to příjemce; spolupachatel se vymění za příjemce (nikdo nebude na úkolu dvakrát).
Příjemce dostane **soukromou zprávu** se seznamem převzatých úkolů, do kanálu se napíše souhrn a v historii každého úkolu je, kdo ho komu předal. Hotové úkoly se nepředávají.
Předání se děje celé nebo vůbec: když by příjemce u některého úkolu nesměl být pachatelem (v kategorii se nenabízí, nebo na úkolu už je), úkolník nic nepředá a řekne u kterého úkolu je problém. Najednou jde předat nejvýš 300 úkolů.

## Týdenní přehled „co hoří“

Soukromá zpráva na začátku týdne s tím, co člověk (jako pachatel nebo spolupachatel) potřebuje řešit: **🔴 po smrtolajně**, **⏰ tento týden** (příštích 7 dní), **🚩 red flag** a **⏳ čekání skončilo** (vždy nejvýš 8 úkolů v oddílu). Když nic nehoří, přijde krátké „nic ti nehoří“. Zapíná se **u každého vedoucího zvlášť**
v okně *Lidé* (přepínač **týdně** u jeho jména; zapnout si ho smí jen on sám a potřebuje zapnuté soukromé zprávy a Discord ID), tlačítkem **Přehled teď** si ho pošle hned na zkoušku. Pod přehledem jsou tlačítka nebo výběr **Hotovo** přímo v Discordu, pokud jsou zapnutá (viz níže).
Chodí ve `weekly_digest_day` (1 = pondělí … 7 = neděle) od hodiny `weekly_digest_hour` (jinak `reminder_hour`); celkové vypnutí: `'weekly_digest' => false`. Ručně pro všechny: `php cron.php --tyden`.

## Moje úkoly

Pro každého vedoucího, který je v úkolníčku veden jako člověk (superadmin si ho zvolí v *Uživatelé → Superadmin*), je **nad úkoly** sekce **Moje úkoly**:
nehotové úkoly, kde je hlavní pachatel nebo spolupachatel, seřazené po *po smrtolajně → do týdne → později → bez smrtolajny*, jako **kompaktní tabulka**: jeden řádek na úkol, sloupce *Úkol* (dlouhý název se ořízne třemi tečkami, celý je vidět po najetí myší), *Kategorie*, *Smrtolajna* a *Stav* (štítky „páchání dobra probíhá“ a „čeká se na“), vlevo kolečko pro rychlé splnění. Zobrazí se nejvýš 15 úkolů, zbytek je pod odkazem. Na úzké obrazovce (telefon) se sloupce skládají pod název úkolu.
Jde sbalit (stav se pamatuje u účtu). Tlačítko **Moje úkoly** vedle filtru pachatele ukáže na nástěnce jen tvoje úkoly. U úkolů, které vidí i **praktikanti** (úkol sdílený s nimi, nebo celá kategorie, kterou vidí), je v seznamu Moje úkoly
stejná značka s ikonkou praktikanta jako na kartě, ať víš, že tam nemáš psát nic, co se nemá dostat dál.

## Kalendáře

### Propojit s Google účtem jedním tlačítkem (doporučeno)

V patičce **Kalendář** je nahoře karta **Google Kalendář** s tlačítkem **Propojit s Google účtem**. Vedoucí (a superadmin, který je veden jako člověk) klikne, vybere svůj Google účet,
potvrdí oprávnění a úkolník mu v něm **založí kalendář „Moje smrtolajny (zmrT)“** a plní ho jeho úkoly: nehotové s termínem, kde je hlavní pachatel nebo spolupachatel
(celodenní události, red flag s 🚩). Změna, splnění, smazání nebo přepsání pachatele se v kalendáři projeví samo hned po změně v úkolníčku (a pojistkou denním srovnáním).
Kalendář je **tvůj vlastní** v Googlu, takže se sám objeví i v aplikaci Google Kalendář na Androidu a iPhonu (odběr podle adresy v mobilní aplikaci Google přidat nejde; tohle ano).
Tlačítky na kartě jde **Srovnat teď**, nebo **Odpojit** (úkolník zruší přístup u Googlu a nabídne, zda smazat i kalendář s událostmi).

Úkolník se v Googlu drží minima: oprávnění **`calendar.app.created`** (smí zakládat a upravovat jen kalendáře, které sám vytvořil; do tvých ostatních kalendářů nevidí),
události označuje skrytou značkou a **nikdy nemění ani nemaže události, které tam nevložil**. Kdyby sis kalendář v Googlu smazal, karta ukáže *Propojení vypršelo* a jedním
kliknutím se propojí znovu (založí se nový kalendář). Totéž při odvolání přístupu v nastavení Google účtu.

**Jak to zapnout (jednou, superadmin; trvá asi 10 minut):**

1. <https://console.cloud.google.com> → vyber nebo vytvoř projekt → *Rozhraní API a služby → Knihovna* → zapni **Google Calendar API**.
2. *Rozhraní API a služby → Obrazovka souhlasu OAuth*: typ uživatele **Externí**, název aplikace třeba „zmrT“, tvoje e-mailová adresa jako podpora i kontakt. Rozsahy (scopes) nepřidávej ručně.
   Pak **stav publikování přepni na „Ve výrobě“ (In production)**, jinak by propojení po 7 dnech přestalo platit.
3. *Přihlašovací údaje → Vytvořit přihlašovací údaje → ID klienta OAuth → Webová aplikace*. V **Autorizované identifikátory URI pro přesměrování** vlož přesně adresu
   `https://oddiltitio.cz/zmrt/google.php` (superadmin ji vidí zkopírovatelnou v okně *Kalendář*; odvozuje se z `base_url`/`app_base_url`, jde přepsat v `google_oauth_redirect`).
4. Zkopíruj **ID klienta** a **Tajný klíč klienta** do `config.php` (`google_oauth_client_id`, `google_oauth_client_secret`, viz `config.sample.php`).
5. Hotovo: v okně *Kalendář* se objeví tlačítko **Propojit s Google účtem**.

Co čekat: protože aplikace není u Googlu ověřená (ověření stojí čas a ve vlastním týmu nemá smysl), Google při prvním propojení ukáže varování **„Google neověřila tuto aplikaci“**.
Pokračuje se přes *Rozšířené → Přejít na zmrT (nebezpečné)*; oprávnění je omezené na vlastní kalendář aplikace, jak je popsáno výše. Neověřená aplikace smí mít **nejvýš 100 propojených účtů**,
což pro oddíl bohatě stačí. Přístupové a obnovovací klíče se ukládají v databázi (`data/ukolnicek.sqlite`, složka `data/` je zavřená pro web) a při odpojení se u Googlu odvolají.
`google.php` (návrat z Googlu) žádnou výjimku v Cloudflare Access nepotřebuje: do něj se vrací tvůj prohlížeč, který už je přihlášený.

> **Android a iPhone:** tlačítko funguje v prohlížeči telefonu. Kalendář je ve tvém Google účtu, takže se objeví v aplikaci Google Kalendář; kdyby tam hned nebyl, zkontroluj v jejím *Nastavení* u účtu, že je kalendář „Moje smrtolajny (zmrT)“ zaškrtnutý. Když by propojení na telefonu nešlo dokončit,
> propoj se z počítače: kalendář se pak sám synchronizuje do telefonu. Záložní odkaz *Jiný způsob* (níže) je spíš pro počítač, aplikace Google Kalendář na Androidu odběr podle adresy nepřijímá.

### Odběr „moje smrtolajny“ (ICS) – jiný způsob, bez propojení s Googlem

V patičce **Kalendář** si každý vedoucí (a superadmin) zapne odběr svých smrtolajen: dostane tajnou adresu, kterou vloží do Google Kalendáře
(*Další kalendáře → ＋ → Z adresy URL*), Apple Kalendáře nebo Outlooku. Objeví se v něm nehotové úkoly s termínem, kde jsi hlavní pachatel nebo spolupachatel,
jako celodenní události (red flag s 🚩 a vysokou prioritou) s připomenutím v hodinu `reminder_hour`. Splněné, smazané a úkoly z vyřešených kategorií tam nejsou.
Adresa je tajná (kdo ji zná, úkoly vidí, ale nic měnit nemůže); tlačítkem *Nová adresa* se stará zruší, *Zrušit odběr* ji vypne.
Kalendářové aplikace se stahují samy (Google obvykle jednou za půl dne až den), proto změny nejsou okamžité. V okně *Kalendář* je tenhle způsob schovaný pod *Jiný způsob*; 
tlačítko **Přidat do Google Kalendáře** tam otevře Google s adresou odběru vyplněnou, ale v mobilní aplikaci Google Kalendář odběr podle adresy přidat nejde, tam použij propojení výše.

> **Cloudflare Access (povinné):** kalendářová aplikace se nepřihlašuje, a tak by ji Access poslal na přihlášení Googlu a kalendář by zůstal prázdný.
> V Zero Trust vytvoř druhou aplikaci jen pro cestu `…/zmrt/kalendar.php` s politikou **Bypass** (*Include: Everyone*), stejně jako u `cron.php`. Adresa je chráněná
> dlouhým náhodným klíčem. Bez téhle výjimky odběr nefunguje.

Ve `config.php` jde nastavit `base_url` (adresa úkolníčku, např. `https://oddiltitio.cz/zmrt`), ať se odkazy v kalendáři skládají správně i když úkolník někdo otevře jinou adresou.

### Společný kalendář red flag (zápis do tvého Google Kalendáře)

Máš-li už svůj kalendář pro red flag úkoly, úkolník do něj může **sám zapisovat**. Vedoucí si nic nevolí a odběr si nemohou ani zapnout, ani vypnout:
kalendář je jeden pro všechny, kdo ho mají v Googlu nasdílený (to si řídíš v Google Kalendáři).

Co se do něj zapisuje: každý **nehotový, nesmazaný úkol s red flagem a smrtolajnou**, který není ve vyřešené ani smazané kategorii, jako **červená celodenní událost** s názvem
`🚩 Název úkolu` a popisem (kategorie, pachatelé, stav, podúkoly, popis, odkaz na úkol). Změní se úkol (název, smrtolajna, pachatelé…), změní se událost;
splní-li se, smaže-li se, zruší-li se red flag nebo smrtolajna, událost z kalendáře zmizí; kdyby někdo událost v Googlu smazal ručně, úkolník ji vloží znovu.
Děje se to samo po každé změně úkolu (a pojistkou při každém běhu cronu). Úkolník **nikdy nemění ani nemaže události, které tam sám nevložil**.

**Jak to napojit (jednou, jen superadmin; Google chce účet služby):**

1. Na <https://console.cloud.google.com> vytvoř projekt (nebo použij existující) a zapni v něm **Google Calendar API** (*Rozhraní API a služby → Knihovna*).
2. *IAM a správa → Účty služeb → Vytvořit účet služby* (název třeba „zmrt“, role a přístupy zadávat nemusíš).
3. U účtu služby *Klíče → Přidat klíč → Vytvořit nový klíč → JSON*. Stáhne se soubor `.json`.
4. Zkopíruj e-mailovou adresu účtu služby (končí na `.iam.gserviceaccount.com`).
5. V Google Kalendáři otevři nastavení svého red flag kalendáře → *Sdílet s konkrétními lidmi nebo skupinami* → přidej tu adresu s oprávněním **Provádění změn událostí**.
6. Tamtéž v části *Integrace kalendáře* zkopíruj **ID kalendáře** (vypadá jako `abc123@group.calendar.google.com`).
7. V úkolníčku: patička → **Kalendář** → dole *Společný kalendář red flag*: vlož adresu kalendáře a celý obsah staženého `.json` a dej **Napojit kalendář**.
   Úkolník ověří spojení (vloží a hned smaže zkušební událost), uloží klíč a provede první srovnání. Když je něco špatně, hláška hned řekne co (nenalezený kalendář, chybějící právo, vypnuté API…).
   Místo ID jde vložit i „Tajnou adresu ve formátu iCal“ nebo odkaz na sdílení: úkolník si z něj ID vytáhne a tajnou část nikam neukládá.

Klíč účtu služby se uloží do `data/google-klic.json` (práva 600, složka `data/` je zavřená pro web; do databáze ani do záloh se nedostane). Je to heslo k zápisu
do toho jednoho kalendáře, proto ho nikam nekopíruj ani nepošli. **Odpojit** v okně klíč smaže a nabídne, zda z kalendáře smazat i události, které tam úkolník vložil.
*Změnit adresu nebo klíč* přepne na jiný kalendář (události ze starého se uklidí). *Srovnat teď* provede srovnání hned.

Když Google chvíli nefunguje nebo chybí právo, úkolník to **nikdy neshodí práci s úkoly**: chybu ukáže v okně *Kalendář* (superadmin) a po pěti minutách (u chybějícího práva po patnácti)
to zkusí znovu. Při obnově databáze ze zálohy se osiřelé události úkolníčku v kalendáři při nejbližším srovnání smažou (poznají se podle skryté značky).
Ruční srovnání z příkazové řádky: `php cron.php --kalendar`. Pro Google Workspace platí totéž; pokud organizace zakazuje vytváření klíčů účtů služby, musí to povolit správce.

## Měsíční souhrn na Discordu

První den nového měsíce (od hodiny `reminder_hour`) přijde do **společného kanálu / vlákna** souhrn minulého měsíce: kolik úkolů se splnilo, kolik přibylo, kolik je otevřených a po smrtolajně,
kdo napáchal nejvíc dobra, které kategorie, a nejbližší smrtolajny. **Nikdy se neposílá do soukromých zpráv.** Vypnutí: `'monthly_summary' => false` v `config.php`.
Hned (pro zkoušku nebo zpětně): `php cron.php --souhrn`. Po nahrání funkce se nic zpětně neposílá, první souhrn přijde první den dalšího měsíce.

## Měsíční záloha jako zašifrovaný soubor do kanálu na Discordu

Jednou za měsíc (první dny měsíce od `reminder_hour`) pošle úkolník do **společného kanálu** zálohu databáze jako **soubor zašifrovaný heslem**, ať ji máš i mimo server.
Kanál může číst víc lidí než jen vedoucí, proto se **nikdy neposílá nešifrovaná**: bez hesla se záloha nepošle vůbec.

1. V `config.php` nastav **`backup_discord_password`** (aspoň 8 znaků, ulož si ho i do správce hesel: **bez něj se záloha nerozbalí**) a nech `backup_discord` zapnuté.
2. Bot ve společném kanálu potřebuje právo **Připojovat soubory** (*Attach Files*). Posílá se přes bota (`discord_bot_token`, `discord_channel_id`), ne přes webhook.
3. Soubor je ZIP s šifrováním AES-256 (rozbalí 7-Zip, WinRAR i Keka; PHP potřebuje rozšíření ZipArchive). Když ZIP s AES nejde, vznikne soubor `.enc`, který se rozbalí příkazem
   `openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -in zaloha.enc -out ukolnicek.sqlite` (přepínač `backup_discord_openssl` = vždy takhle).
4. Největší soubor je `backup_discord_max_mb` (9 MB, Discord u běžných serverů přijme 10); větší záloha se neposílá a zůstane jen na serveru.

Hned na zkoušku: superadmin v patičce **Discord → Poslat zálohu teď**, nebo `php cron.php --zaloha-discord`. Do zálohy se **nedostává** `data/google-klic.json` (klíč účtu služby) a nikdy se neposílá bez šifrování.
Heslo je jediné, co záloha chrání; kdo zná heslo a má soubor, má všechna data úkolníčku. Obnova: rozbalenou `ukolnicek.sqlite` nahraj na server do `data/`.

## Tlačítka „Hotovo“ a „Znovu otevřít“ přímo v Discordu

Pod připomínkami a zprávami o úkolech se objeví tlačítko **Hotovo** (po splnění se změní na **Znovu otevřít**), takže úkol jde splnit jedním kliknutím, aniž bys otevíral úkolník.
U zpráv se **souhrnem víc úkolů** (třeba denní připomínky) je místo tlačítek rozbalovací výběr *Hotovo: vyber úkol…* (a *Znovu otevřít*). Kdo smí kliknout, se pozná podle Discord ID: **superadmin**, každý, kdo je v seznamu lidí (mimo osoby zapsané jen v projektové kategorii),
a u úkolů v projektové kategorii jen jejich pachatel a spolupachatelé. Kdo zapsaný není, dostane vysvětlení jen pro sebe. Splnění se zapíše pod jménem osoby, která klikla
(do historie „Nějaké Jméno, tlačítko na Discordu“), a u opakovaných úkolů vznikne další výskyt stejně jako při splnění v úkolníčku. Zpráva se po kliknutí sama přepíše („✅ Hotovo: Jméno, datum“).

**Jednorázové nastavení:**

1. <https://discord.com/developers/applications> → tvoje aplikace (ta, ze které je bot) → *General Information*.
2. **Interactions Endpoint URL** = adresa `discord.php`, třeba `https://oddiltitio.cz/zmrt/discord.php` → *Save*. Discord adresu hned zkusí zavolat; musí proto jít otevřít bez přihlášení.
3. Ze stejné stránky zkopíruj **Public Key** a vlož ho do `config.php` jako `discord_public_key`.
4. **Cloudflare Access:** pro `…/zmrt/discord.php` vytvoř aplikaci s politikou **Bypass** (*Include: Everyone*), stejně jako u `cron.php` a `kalendar.php`. `discord.php` je bezpečné nechat otevřené:
   každé volání se ověřuje **podpisem od Discordu (Ed25519)** a bez platného podpisu se zamítne.
5. Superadmin v patičce **Discord** vidí stav nastavení (co chybí) a může dát **Zkouška tlačítek** (pošle do kanálu zkušební zprávu s tlačítkem).
   Zkouška se posílá **hned** (ne přes frontu) a výsledek se napíše přímo do okna: zeleně, že zpráva je v kanálu, nebo červeně **skutečný důvod, proč ji Discord odmítl**, s radou, co opravit
   (`Missing Access` = bot kanál nevidí, `Missing Permissions` = nesmí psát, `Unknown Channel` = špatné `discord_channel_id`, `401` = špatný `discord_bot_token`). Stejně se do okna píše výsledek **Poslat zálohu teď**.
   Hlášky dole na obrazovce (potvrzení, chyby) jsou vidět i **nad otevřeným oknem**.
6. **Když Discord po kliknutí na tlačítko napíše „Tato aplikace neodpověděla včas“:** Discord se k `discord.php` nedostal, nebo mu odpověď nedošla do 3 sekund. Nejčastější příčina je chybějící
   **Bypass v Cloudflare Access** pro `…/zmrt/discord.php` (bod 4): Discord by pak dostal přihlašovací stránku Googlu místo odpovědi. V okně **Discord** (superadmin) jsou na to dva pomocníci:
   tlačítko **Zkontrolovat adresu** zavolá `discord.php` zvenku stejně jako Discord a napíše česky, co našlo (Access přesměrovává na přihlášení, Cloudflare vrací 403 nebo 503, adresa neexistuje, server je pomalý,
   nebo je vše v pořádku), a řádek **Kliknutí z Discordu** ukazuje posledních pár volání, která na server opravdu došla (čas, odpověď, doba, případný problém s podpisem).
   Když se po kliknutí **neobjeví žádný nový řádek**, volání na server nedošlo, a chyba je tedy v Cloudflare (Bypass, WAF), ne v aplikaci.
   **Když „Zkontrolovat adresu“ hlásí 403:** pod zprávou je rozpis *Co se vrátilo* (HTTP kód, server, **Ray ID**, hlavička `cf-mitigated`, text stránky) pro tři zkoušky: POST jako od Discordu, obyčejné GET
   a POST s hlavičkou Discordu. Z toho se pozná, **kde se to láme**:
   - *GET dojde až k aplikaci (HTTP 405 „Jen POST“), ale POST dostane 403* → výjimka v Cloudflare Access funguje, POST zastavuje **WAF / Bot Fight Mode / Browser Integrity Check** (Cloudflare → Security → Events, podle Ray ID tam najdeš pravidlo; přidej výjimku *Skip* pro cestu `/zmrt/discord.php`; Bot Fight Mode jde u bezplatného plánu jen vypnout).
   - *všechny tři zkoušky dostanou „Just a moment…“ (`cf-mitigated challenge`)* → zastavuje je **vlastní WAF pravidlo s akcí Managed Challenge** (např. „cesta obsahuje `/zmrt`“). Pravidla Security → Security rules se vyhodnocují **shora dolů** a Challenge i Block končí vyhodnocování, takže pravidlo **Skip pro `/zmrt/discord.php` musí být nad ním** (nebo do podmínky challenge přidej `a cesta se nerovná /zmrt/discord.php`, stejně jako u `cron.php`). Skip pod pravidlem s Challenge se nikdy nedostane ke slovu (0 událostí).
   - *i GET dostane 403* → požadavek se k aplikaci nedostane vůbec. Zkontroluj, že politika Access aplikace pro `discord.php` má **akci Bypass** (samotný název politiky nic neznamená; **Allow s „Everyone“ přihlášení pořád vyžaduje**) a že **host a cesta** aplikace přesně sedí s `base_url` (`oddiltitio.cz` ≠ `www.oddiltitio.cz`). Konkrétnější cesta vyhrává, takže `…/zmrt/discord.php` musí mít vlastní aplikaci s Bypass.
   - *403 bez Cloudflare* (hlavička `server` není `cloudflare`) → blokuje hosting (ModSecurity, `.htaccess`).
   - *Projde jen zkouška s hlavičkou Discordu* → zastavuje se jen naše zkouška, skutečný Discord nejspíš projde.
   Zkouška běží z adresy hostingu, ne z Discordu, a Cloudflare ji může posuzovat jinak než skutečný Discord. **Rozhodující je řádek *Kliknutí z Discordu***: když se po kliknutí na tlačítko objeví nový řádek, Discord se k aplikaci dostal.

**Odpověď do 3 sekund:** Discord čeká na odpověď na kliknutí jen 3 sekundy, proto se splnění zapíše v jedné krátké transakci a odpověď se pošle hned. Zprávy do kanálu a další práce na pozadí
(odeslání, Google kalendář) se dělají až po odpovědi: na PHP-FPM a LiteSpeed (běžný hosting) rovnou, jinde (Apache `mod_php`, vestavěný server) je spustí krátké zavolání `cron.php` na pozadí.
To druhé potřebuje vyplněný `cron_key` (viz *Připomínky smrtolajen*); adresu, na kterou se volá, jde zadat v `config.php` jako `cron_kick_url` (výchozí je `base_url`) – hodí se, když je úkolník
za Cloudflare Access a `cron.php` má výjimku (Bypass). Bez `cron_key` se zprávy odešlou při nejbližším běhu cronu nebo při dalším otevření úkolníčku (splnění samo se zapíše vždy).

Omezení: **ve společném kanálu fungují tlačítka jen přes bota** (`discord_bot_token` + `discord_channel_id`), **webhook tlačítka neumí**; zprávy přes webhook proto přijdou bez tlačítek.
Soukromé zprávy tlačítka mají vždy, když je bot a veřejný klíč nastavený. Bez `discord_public_key` se tlačítka do zpráv nedávají vůbec; `'discord_buttons' => false` je vypne i s klíčem.

## Aplikace na telefonu i počítači (PWA)

Úkolník se dá **nainstalovat jako aplikace**: vlastní ikona, celá obrazovka bez adresního řádku, rychlejší načítání. V patičce je **Aplikace** s návodem pro tvoje zařízení
(Android / Chrome: *Nainstalovat aplikaci*; iPhone / Safari: *Sdílet → Přidat na plochu*; počítač: ikonka instalace v adresním řádku Chromu a Edge).
Přihlášení i data zůstávají stejná, data jsou pořád na serveru. Instalace funguje jen přes **https**. Do stránky se manifest a ikony vloží samy z `assets/pwa.js`; zpevnit to jde i ručně v `index.php`:

```html
<link rel="manifest" href="manifest.php" crossorigin="use-credentials">
<link rel="apple-touch-icon" href="assets/pwa/apple-touch-icon.png">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="zmrT">
```

Za **Cloudflare Access** se manifest stahuje s přihlášením (proto `crossorigin="use-credentials"`), výjimka není potřeba. Soubory `sw.js` a `manifest.php` musí ležet ve stejné složce jako `index.php`.
Název aplikace se bere z `app_title`.

### Práce bez internetu (offline)

Aplikace (nainstalovaná i otevřená v prohlížeči) **funguje i bez internetu** a změny se po připojení **samy promítnou** na server.

- **Dovezení do zařízení:** po přihlášení si service worker (`sw.js`) uloží stránku a všechny soubory aplikace a prohlížeč si pamatuje poslední stav úkolů. První offline použití proto vyžaduje
  **jednu návštěvu s internetem** (po ní už se aplikace otevře i v letadle). Po aktualizaci aplikace se nová verze stáhne při prvním otevření s internetem.
- **Co jde offline:** upravit úkol (název, popis, smrtolajna, pachatelé, odkazy, stavy…), **splnit** a vrátit, **smazat**, **přesunout** (i přetažením), **založit nový úkol** (i rychlým přidáním)
  a pracovat s **podúkoly**. Úkol založený offline se hned ukáže v seznamu (se značkou ⏳) a dá se dál upravovat.
- **Co offline nejde** (aplikace to řekne): komentáře a zmínky, akce, lidé, kategorie, Discord, kalendáře, statistiky a nastavení. Tohle potřebuje připojení.
- **Pruh dole** ukazuje, že jsi offline a kolik změn čeká. Po připojení se změny odešlou samy (do pár vteřin, nebo hned tlačítkem *Zkusit teď*), **ve stejném pořadí, v jakém vznikly**,
  a pruh to potvrdí. Každá změna má své ID operace, takže se **nikdy neprovede dvakrát**, ani když se odpověď serveru cestou ztratí nebo se odesílání přeruší. Fronta přežije zavření aplikace i vypnutí telefonu.
- **Když se mezitím něco stalo jinde:** *poslední zápis vyhrává* – offline změna se uplatní vždycky. Když úkol mezitím upravil někdo **jiný**, ukáže se po odeslání zpráva *Co se stalo*
  (kdo a kdy, a že se jeho změna přepsala). Změna, kterou server odmítne (úkol mezitím někdo smazal, už na něj nemáš právo), se zahodí a také se objeví v téhle zprávě. Splnění a smazání se tím nikdy neztratí potichu.
- **Vedlejší účinky se dělají až při odeslání:** zprávy na Discordu (zadání, splnění), historie změn i opakování úkolů se zapíšou, **až když se změna dostane na server**. Hláška o splnění tak může přijít se zpožděním.
- **Odhlášení** smaže ze zařízení frontu i uloženou kopii dat. Když máš neodeslané změny a odhlásíš se bez internetu, aplikace se zeptá, jestli o ně nechceš přijít.
- **Bezpečnost:** uložená kopie dat v zařízení **není šifrovaná** (stejně jako vše, co si prohlížeč pamatuje); je to kopie toho, co tvůj účet vidí. Na sdíleném zařízení se proto vždycky **odhlaš**.
- **Za Cloudflare Access (přihlášení přes Google):** když vyprší přihlášení Access, spojení se serverem se tváří jako výpadek a změny zůstanou ve frontě; otevři úkolník v prohlížeči s internetem, přihlas se
  a fronta se odešle sama. Nepřihlášený prohlížeč bez uložené kopie dat offline nic neukáže (není co). Odhlášení se pozná a hlásí se jako **Chyba připojení** (viz níže); změny z fronty se při něm nezahazují.

### Chyba připojení po odhlášení z Cloudflare

Když tě uprostřed práce Cloudflare Access odhlásí (třeba při zakládání úkolu), požadavek se k aplikaci nedostane a Cloudflare vrátí chybu **403** (nebo přesměruje na přihlášení). Aplikace to pozná
(vlastní chyby aplikace mají vždy zprávu v JSON, ty se zobrazují jako dřív) a místo „Chyba (403)“ ukáže okno **Chyba připojení**:

- řekne, že jde o chybu připojení (vypršelo přihlášení do Cloudflare) a že poslední akce se neuložila;
- **Zkopírovat moje údaje** dá do schránky, co máš rozepsané v otevřeném okně nebo detailu úkolu (názvy, popisy, data…), a **teprve potom se odemkne Obnovit stránku**
  (Esc okno nezavře, ať o rozepsané nikdo nepřijde); nic rozepsaného nemáš → stránku jde obnovit hned;
- **Přihlásit se v nové kartě** otevře úkolník v nové kartě, kde se přihlásíš; potom **Přihlášeno, zkusit znovu** ověří spojení, okno zavře a **neodeslaná akce se sama dokončí** (Cloudflare ji zastavil dřív, než došla k aplikaci, takže se nikdy neprovede dvakrát).
  Rozepsaný formulář tak zůstane a nic se nemusí psát znovu;
- když Cloudflare zablokuje požadavek i po přihlášení (třeba pravidlo WAF u zvláštních znaků v textu), aplikace to řekne a poradí text upravit.

## Aby tě to neodhlašovalo

Odhlásit tě mohou **dvě různé věci** a každá se nastavuje jinde:

1. **Přihlášení do úkolníčku** (heslo vedoucího, praktikanta nebo projektu). Dřív se ukládalo do výchozího úložiště relací PHP, které na sdíleném hostingu
   maže soubory už **po zhruba 24 minutách nečinnosti** (a úklid je společný pro všechny weby na serveru). Stačilo mít zavřenou kartu nebo telefon v kapse a úkolník se po návratu ptal na heslo.
   Teď si úkolník drží relace **ve vlastní složce `data/sessions/`** (je z webu zavřená stejně jako databáze), kde je nikdo cizí neuklízí, a platí **`session_days` dní (výchozí 30)
   od poslední návštěvy**: každá návštěva lhůtu prodlouží znovu, takže pokud úkolník aspoň jednou za měsíc otevřeš, nikdy se na heslo ptát nebude. Po nahrání této verze se **každý přihlásí ještě jednou**
   (staré relace zůstaly v původním úložišti), a pak už to vydrží. Změní-li se tvé heslo (nebo ho správce zruší), tě to z bezpečnostních důvodů odhlásí dál, jak je to popsané u hesel.
2. **Přihlášení do Cloudflare Access** (Google). To se děje **ještě před úkolníčkem**, aplikace do něj nevidí a nemůže ho prodloužit. Výchozí doba je u Cloudflare **24 hodin**, a právě
   tohle bývá důvod, proč se po dni „ztratí spojení“ a objeví se okno *Chyba připojení* (viz výše). Nastav ji na **jeden měsíc** (to je u Cloudflare nejdelší možná doba):
   - **Zero Trust → Access controls → Applications →** tvoje aplikace (adresa `…/zmrt`) **→ Edit → Session Duration → `1 month`**;
   - **Zero Trust → Access controls → Policies →** pravidlo, které aplikaci povoluje (to s tvými Google účty) **→ Edit → Session Duration**: nech prázdné (převezme se doba aplikace) nebo také `1 month`;
   - **Zero Trust → Access controls → Access settings → Global session duration →** `1 month`. Platí, jen pokud je nižší než u aplikace, takže ji pak nic neukrátí.
   Pokud máš aplikaci `discord.php` s obejitím (*Bypass*), tam se nic nenastavuje. Nová doba platí až od dalšího přihlášení do Cloudflare. Hned jde vynutit tlačítkem *Revoke existing tokens* u aplikace
   (odhlásí všechny, i tebe) nebo prostě po vypršení staré relace. Cloudflare relaci neprodlužuje používáním, takže se **jednou za měsíc** přihlásíš přes Google znovu. To je tvoje „jednou za měsíc“.

V `config.php` jde dobu změnit řádkem `'session_days' => 30,` (1 až 365).

## Zálohování

Celá data jsou v `data/ukolnicek.sqlite` – stačí stahovat ten jeden soubor.

Úkolníček si před rizikovými zásahy sám ukládá **zálohu** do `data/zaloha-<důvod>-RRRRMMDD-HHMMSS.sqlite`:
před **Promazat data** (`zaloha-pred-promazanim-…`) a před jednorázovým úklidem historie při aktualizaci
(`zaloha-pred-uklidem-…`). Uchovává se posledních 10 záloh, starší se mažou. Složka `data/` je zavřená pro web
(`.htaccess`), ale na nginx ji nezapomeň zakázat (viz Instalace). Zálohu obnovíš zkopírováním souboru jako `ukolnicek.sqlite`.
Navíc se **jednou denně sama** (při prvním průchodu kontroly smrtolajen) uloží **denní záloha** `data/autozaloha-RRRRMMDD.sqlite`;
drží se posledních 14 (`backup_keep` v `config.php`), starší se mažou. Vypnutí: `'backup_daily' => false`. Hned: `php cron.php --zaloha`.
Zálohy mají práva 600 a nepočítají se do těch „před promazáním“ (ty se mažou zvlášť). Soubor `data/google-klic.json` (klíč ke Google Kalendáři) se do záloh nekopíruje.
Odpovědi na „Kdo jsi?“ jsou v samostatném textovém souboru `data/kdo-jsi.txt`, ten je potřeba stahovat zvlášť.
Kopii databáze, zašifrovanou heslem, pošle jednou měsíčně i Discord (viz *Měsíční záloha jako zašifrovaný soubor do kanálu na Discordu*).
Z kalendářů propojených s Googlem se nic nezálohuje: události se po obnově databáze samy srovnají podle úkolů.
**Fotky úkolů** (složka `data/photos/`) se do záloh databáze **nekopírují** – v databázi je jen jejich seznam. Chceš-li je mít v záloze, stahuj občas přes FTP celou složku `data/photos/`.
Po obnově samotné databáze bez složky by se u úkolů ukázaly prázdné náhledy.

## Soubory

| Soubor | K čemu |
|---|---|
| `index.php` | stránka aplikace |
| `api.php` | JSON API pro stránku |
| `cron.php` | připomínky a odesílání zpráv |
| `lib.php`, `notify.php` | databáze a Discord |
| `gcal.php` | zápis red flag úkolů do společného Google Kalendáře (účet služby) |
| `gme.php`, `google.php` | osobní propojení s Google účtem (OAuth), kalendář „Moje smrtolajny (zmrT)“; `google.php` je návrat z Googlu |
| `akce.php` | akce, balíčky úkolů, vyhodnocení po akci, hromadné zadání, předání agendy |
| `sablony.php` | šablony celých kategorií a jejich automatické zakládání |
| `dcui.php`, `discord.php` | zprávy s tlačítky a „čekání“; `discord.php` přijímá kliknutí z Discordu (ověřuje podpis) |
| `kalendar.php` | odběr kalendáře „moje smrtolajny“ (ICS, tajná adresa) |
| `manifest.php`, `sw.js` | instalace jako aplikace (PWA); musí ležet vedle `index.php` |
| `assets/plus.js` | podúkoly, fotky u úkolu, historie, šablony úkolů, okno *Kalendář* |
| `assets/katsab.js` | šablony celých kategorií (seznam, editor, zakládání, návrh z kategorie) |
| `assets/akce.js` | okno *Akce*, balíčky úkolů, časová osa, vyhodnocení a roční přehled |
| `assets/agenda.js` | zápis ze schůzky, předání agendy a okno *Discord* |
| `assets/import.js` | jednorázový import úkolů z CSV (ikonka 📥 v nastavení kategorie; načítá se až při použití) |
| `assets/pwa.js`, `assets/pwa/` | PWA: manifest, ikony a okno *Aplikace* |
| `assets/offline.js` | offline režim: fronta změn v zařízení, odeslání po připojení, pruh „Jsi offline“ a zpráva *Co se stalo* |
| `assets/style.css` | vzhled (barvy a tvary Titia) |
| `assets/hlasky.js`, `assets/celebrate.js` | hlášky a animace po splnění úkolu |
| `assets/links.js` | odkazy u úkolů |
| `assets/milestone.js` | oslava osobního milníku (fanfára, potlesk, tleskající ruce) |
| `assets/stats.js` | okno se statistikami |
| `assets/specials.js` | hlášky „Je deset hodin?!“, první pachatel v kategorii a vláček |
| `assets/comments.js` | komentáře u úkolů se zmínkami (@) |
| `assets/leaders.js` | okno *Uživatelé* (vedoucí, praktikanti, záložka *Superadmin*), pozdrav po přihlášení, zapomenuté heslo a vynucená změna hesla |
| `assets/nirvana.js` | skrytá nirvána (snová scéna s vyřešenými úkoly a hudbou z YouTube; video se nezobrazuje) |
| `assets/extra.css` | styly milníků, statistik, patičky, hesel a dalších novinek (doplňuje `style.css`, ten se nemění) |
| `assets/fonts/` | písmo (Rubik; sem patří i soubory Delmu) |
| `assets/letokruhy.svg` | letokruhy na pozadí |
| `assets/*.js` | ostatní skripty stránky |
| `data/photos/` | fotky přiložené k úkolům (vznikne při první fotce; zavřená pro web; **není v zálohách databáze**) |
| `data/ukolnicek.sqlite` | databáze; vedle ní vznikají `zaloha-*.sqlite` (před zásahy) a `autozaloha-*.sqlite` (denní) |
| `data/google-klic.json` | klíč účtu služby ke společnému kalendáři (vznikne po napojení; neposílat dál) |
| `config.php` | tvoje nastavení (vytvoř z `config.sample.php`) |

> `index.php` a `assets/style.css` jsou tvoje upravené a aktualizace je **nepřepisuje**. Novinky (přihlašovací pole,
> přepínač *Vyřešené kategorie*, tlačítko *Promazat data* i oslavné hlášky) se do stránky doplňují z `assets/*.js`
> a `assets/extra.css` samy, takže starší `index.php` funguje dál.
