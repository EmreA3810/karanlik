# KARANLIK

Karanlık bir labirentte geçen, yukarıdan bakışlı bir korku kaçış oyunu. Elinde yalnızca bir fener var; anahtarları topla, kilitli kapıyı aç ve seni avlayan şeylere yakalanmadan bir sonraki bölüme geç.

## Oynanış

- **Labirent:** Her bölüm yeniden üretilir, 11x11'den 31x31'e kadar büyür.
- **Hedef:** Anahtarları (en fazla 5) bul, çıkış kapısını aç. Bataryaları toplayarak feneri canlı tut.
- **Canavarlar:**
  - **Gezgin:** Işıkta görünen uzun karaltı. Feneri açık tutarsan seni daha uzaktan fark eder.
  - **Av Köpeği** (3. bölümden itibaren): Sese gider. Koşma, eşya toplama ve fener tıklaması onu çeker.
  - **Gölge** (5. bölümden itibaren): Fener üstüne vurduğunda donar, karanlıkta hızla yaklaşır.
- **Şişeler:** Yerdeki boş şişeleri topla (en fazla 3), imlecin olduğu yere fırlat. Şişe düştüğü yerde ya da çarptığı duvarda kırılır; ses Gezgin'i ve Av Köpeği'ni oraya çeker. Gölge sese aldırmaz. Seni kovalayan canavar seni hâlâ görüyorsa yalnızca bir saniye duraklayıp sese döner (bu sırada vuramaz); gözden kaybolduysan kovalamayı bırakıp şişeye gider.
- **Zorluk:** Ana menüde Kolay / Normal / Kabus seçilir. Can, başlangıç şişesi, canavar hızı ve görüşü, pil tüketimi buna göre değişir; Kabus'ta 2. bölümden itibaren fazladan bir Gezgin çıkar. Her zorluğun en iyi bölüm rekoru ayrı tutulur.
- **Günlük Labirent:** Ana menüden (ya da G tuşuyla) açılır. Labirent o günün tarihinden üretilir, yani aynı gün herkes aynı labirenti oynar. Tek bölümdür (4. bölüm kuralları, Normal zorluk); çıkışa ulaşma süren kaydedilir ve günün en iyi süresi saklanır.
- **İki Kişilik:** Ana menüden (ya da C tuşuyla) açılır. Aynı bilgisayarda, ortak ekranda oynanır. P1 *Fener*: ışık ve pil onda. P2 *Rehber*: haritayı ve şişeleri taşır, sönük bir lambası vardır, yanındaki pusula en yakın anahtarı gösterir. Canı biten oyuncu yere düşer; arkadaşı yanına gidip etkileşim tuşunu basılı tutarak onu 1 canla kaldırır. İkiniz de düşerseniz oyun biter. Çıkış kapısından birlikte geçmeniz gerekir. Seçili zorluk geçerlidir; rekor tablosuna yazılmaz.
- **Gizli Son:** 10 kayıp notun hepsi okununca özel bir bitiş sahnesi oynar. Sonrasında ana menüdeki "Gizli Son" düğmesinden yeniden izlenebilir.
- **Dolaplar:** Duvarlara gömülü dolaplara saklanabilirsin. İçerideyken canavarlar seni göremez ama nefesin (dayanıklılık) tükenir. Girdiğini gören canavar kapıyı açar, Av Köpeği yakına gelirse kokunu alır.
- **Bölüm arası güçlendirmeler**, labirente saklanmış **kayıp notlar** ve en iyi bölüm rekoru tarayıcıda saklanır.

## Kontroller

| Tuş | İşlev |
| --- | --- |
| WASD / Ok tuşları | Hareket |
| Shift | Koşma (dayanıklılık harcar) |
| Fare | Nişan / fener yönü |
| F / Sağ tık | Feneri aç/kapat |
| E | Kayıp notu oku / dolaba saklan, dolaptan çık |
| Q / Sol tık | Şişe fırlat |
| 1 / 2 / 3, ← → | Ana menüde zorluk seç |
| G | Ana menüde günlük labirenti başlat |
| C | Ana menüde iki kişilik oyunu başlat |
| Ok tuşları / Sağ Shift / Enter | İki kişilikte P2: hareket / koş / etkileşim (saklan, oku, kaldır) |
| Sağ Ctrl / Numpad 0 | İki kişilikte P2: baktığı yöne şişe at |
| M | Keşfedilen alan haritası |
| Esc / P | Duraklat |
| R | Bölümü yeniden başlat |

## Geliştirme

Oyunun tamamı tek bir dosyada: [`index.html`](index.html) içindeki satır içi `<script>`. Harici görsel ya da ses dosyası yok; sesler Web Audio API ile kodda üretiliyor.

```bash
npm install
npm run dev      # http://localhost:3000
npm test         # birim testleri (Node 22.6+)
npm run build    # dist/ klasörüne üretim çıktısı
```

Testler (`src/karanlik.test.ts`) `index.html` içindeki script'i bir Node VM içinde çalıştırarak doğrudan canlı oyun kodunu test eder.
