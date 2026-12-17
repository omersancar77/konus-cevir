# Konuş Çevir — yerel yardımcı

Python **3.11 veya 3.12 (64 bit)** kullanın. Bu klasörde Windows PowerShell:

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe server.py --setup-models
.venv\Scripts\python.exe server.py --extension-id <KONUS_CEVIR_KIMLIGI>
```

`chrome://extensions` sayfasında Geliştirici modu'nu açın. Konuş Çevir
kartındaki 32 harflik kimliği son komutta, açılıştaki yerel erişim anahtarını
da uzantıda kullanın. Anahtar sunucu yeniden başlatıldığında değişir. Komut
penceresini açık tutun; durdurmak için Ctrl+C'ye basın.

İlk model kurulumunda internet gerekir. Normal çalıştırma modelleri yalnızca
diskten yükler; ses ve transkript harici bir API’ye gönderilmez. Paketler ve
modeller toplamda birkaç yüz MB yer gerektirebilir. Kayıt bellekte çözülür;
yardımcı ses, metin veya istek geçmişi tutmaz. Chrome’da yalnızca kullanıcının
seçtiği sekmede ve uzantı etkinken çalışması amaçlanır.

Hız için İngilizce Whisper tiny.en ve yerel Argos EN→TR kullanılır.
Altyazı kayda başladıktan sonra önce kısa ses parçasının tamamlanmasını bekler;
buna modelin işlem süresi eklenir. Kısa parçalar cümleyi kesebilir. Gürültü,
aksan ve özel adlarda tanıma ve çeviri hataları olabilir; anlamı kritik
yerlerde orijinal sesi kontrol edin.

## Teknik sözleşme

Yalnızca `127.0.0.1:8766`, tek uç nokta: `POST /translate`. Tarayıcının
gönderdiği uzantı Origin'i ve `X-Yerel-Token` birlikte gerekir. Gövde ham,
bağımsız bir `audio/webm` (Opus) dosyasıdır; devam parçası veya JSON değildir.
Hedef 2,5–4 saniye, üst sınır 1 MB ve kodu çözülen 6 saniyedir. Yanıt
`{"text":"..."}` veya `{"error":"..."}`. Bekleme kuyruğu yoktur: eşzamanlı
ikinci parça 429 alır. Yalnızca masaüstündeki kişisel kullanım içindir;
internete açmayın veya ters vekil üzerinden yayımlamayın.

`python -m unittest -v` harici modeller olmadan HTTP sözleşmesini sınar.
Model kaynakları: [Faster Whisper](https://github.com/SYSTRAN/faster-whisper),
[Argos model dizini](https://github.com/argosopentech/argospm-index).
Model ağırlıkları projeye dahil değildir.
