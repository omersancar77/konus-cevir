# Konuş Çevir · 0.1 önizleme

X ve Instagram'ın **masaüstü Chrome sekmesinde duyulan İngilizce konuşmaya**
Türkçe altyazı ekleyen bir yerel prototip. Gönderi metnini okumaz. Altyazı
yalnızca kendi ekranında görünür; gönderiye yazılmaz.

## Kurulum

- Chrome 116 veya üstü ve 64 bit Python 3.12 ya da 3.13.
- `chrome://extensions` sayfasında **Geliştirici modu → Paketlenmemiş öğe yükle**
  ile bu projenin `extension` klasörünü seç. Chrome'un gösterdiği uzantı kimliğini
  not et. Bu prototip için Chrome Web Mağazası kurulumu yoktur.
- PowerShell'de proje klasöründen çalıştır:

```powershell
cd backend
python -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt
& .\.venv\Scripts\python.exe server.py --setup-models
& .\.venv\Scripts\python.exe server.py --extension-id UZANTI_KIMLIGI
```

İlk kurulumda gerekli paketler ve modeller indirilir. `python` komutu
bulunmazsa ilk satırda kurulu `python.exe` dosyasının tam yolunu kullan.
Sunucunun gösterdiği
yerel anahtarı Chrome uzantısının kutusuna gir, bir X veya Instagram
videosu açıkken **Başlat**'a bas. Bir video bitince **Durdur**'u kullan.
Yerel servis açık kalmalı; terminali kapatmak servisi durdurur. Anahtarı
başka biriyle paylaşma; sunucuyu yeniden başlatmak yeni bir anahtar üretir.

## Gecikme

Kısa ses parçaları sırayla çözümlenir. Altyazı eski konuşmanın gerisinde
birikmesin diye işlem sürerken gelen parçalar atlanabilir. Bu, yavaş bir
bilgisayarda bazı cümlelerin gösterilmemesi demek. Ses parçasını toplama
süresi ve çözümleme süresi nedeniyle sıfır gecikme mümkün değildir.
İlk açılış/model yükleme süresi ile model ısındıktan sonraki gecikme ayrı ölçülür.

Sentetik İngilizce ses örneğiyle bulut testinde model ısındıktan sonra beş
işlemin ortancası **0,37 saniye** oldu. Eklenti yaklaşık **2,85 saniye** ses
toplar; bunlar birlikte yaklaşık **3,2 saniye** eder. Tarayıcı, oynatıcı ve
donanım gecikmesi bu ölçüme dahil değil. X veya Instagram üzerinde gerçek
uçtan uca süre henüz ölçülmedi.

## Gizlilik ve kapsam

- Yalnızca başlattığın tarayıcı sekmesinin sesi alınır; mikrofon kullanılmaz.
- Ses ve altyazı bellekte işlenir. Ses yerel servise (`127.0.0.1`) gider;
  uygulama ses veya metni bir internet servisine göndermez.
- İlk sürüm İngilizce → Türkçe içindir. Üst üste konuşmalar, müzik ve kelime
  ortasındaki parça sınırları sonucu etkileyebilir. Daha küçük ses parçaları
  gecikmeyi azaltabilir, ancak cümlenin bağlamını da kısaltır.
- X veya Instagram ile bağlantılı resmî bir ürün değildir; hesap şifresi
  veya platform API anahtarı istemez. Yalnızca mevcut sekmede çalınan sesi
  kullanır ve video dosyasını indirmez.
- Tarayıcıda korumalı ses, tam ekran ve oynatıcı değişiklikleri test edilene
  kadar desteklenmiş sayılmaz.

## Testler

- Yerel servis: `cd backend` ve `python -m unittest -v`
- Uzantı: `cd extension` ve `node --test tests/extension.test.cjs`

Node.js yalnızca uzantının testleri için gereklidir.

## Altyapı ve lisans

[Chrome tabCapture](https://developer.chrome.com/docs/extensions/reference/api/tabCapture),
[faster-whisper](https://github.com/SYSTRAN/faster-whisper) ve
[Argos Translate](https://github.com/argosopentech/argos-translate) kullanılır.
Model ve üçüncü taraf paketleri bu arşive dahil değildir.
