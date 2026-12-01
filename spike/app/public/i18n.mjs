// Minimal UI i18n: Turkish is the source text, English is a lookup table.
// Static DOM is translated on load; dynamic renderers call translateDom()/t().

const DICT = {
"Dijital kütüphaneniz. Okumaya ayrılmış bir alan.": "Your digital library. A space for reading.",
"LibEdge E-Kütüphane": "LibEdge E-Library",
"E-Kütüphane": "E-Library",
"Kitaplarınızı keşfedin, kaldığınız yerden okuyun ve notlarınızı bir arada tutun. LibRead, kurumunuzun ve hesabınızın erişebildiği yayınları tek bir çalışma alanında buluşturur.": "Discover books, pick up where you left off, and keep your notes together. LibRead brings the publications available to your institution and account into one workspace.",
"Kütüphaneyi keşfedin": "Discover your library",
"Katalogda arayın, yayınları filtreleyin ve favorilerinizi oluşturun.": "Search the catalog, filter publications, and build your favourites.",
"Okumaya odaklanın": "Focus on reading",
"Tarayıcınızda okuyun; yer imleri ve okuma geçmişiyle kaldığınız yere dönün.": "Read in your browser and return to your place with bookmarks and reading history.",
"Notlarınızı bir arada tutun": "Keep your notes together",
"Okurken vurgulayın, not alın ve çalışmanızı düzenleyin.": "Highlight, take notes, and organise your work as you read.",
"Size açık yayınlara ulaşın": "Access your available publications",
"Kütüphane ve okuyucuyu kullanmak için LibEdge hesabınızla giriş yapın. Erişiminiz, hesabınıza veya kurumunuza tanımlanan ürün ve yayınlara bağlıdır.": "Sign in with your LibEdge account to use the library and reader. Access depends on the products and publications assigned to your account or institution.",
"Bir sayfa daha. Bir fikir daha.": "One more page. One more idea.",
"LibRead hakkında": "About LibRead",
"LibEdge ürünleri": "LibEdge products",

  "Ayarlar kaydedildi; güncel yönetim verisi alınamadı. Paneli yeniden açın.": "Settings saved, but current admin data could not be refreshed. Reopen the panel.",
  "Katalog sıralaması": "Catalogue order",
  "Katalog dili": "Catalogue language",
  "Katalog yayıncısı": "Catalogue publisher",
  "Başlangıç yayın yılı": "Publication year from",
  "Bitiş yayın yılı": "Publication year to",
  "Katalog filtreleri": "Catalogue filters",
  "İlgi / eklenme sırası": "Relevance / date added",
  "Kitap adı A–Z": "Book title A–Z",
  "Kitap adı Z–A": "Book title Z–A",
  "En yeni yayınlar": "Newest publications",
  "Yazar adı A–Z": "Author name A–Z",
  "Okumaya devam et": "Continue reading",
  "Tüm katalog dilleri": "All catalogue languages",
  "Tüm katalog yayıncıları": "All catalogue publishers",
  "Kitap favorisi": "Favourite book",
  "Kitap okuma ilerlemesi": "Book reading progress",
  "Kişisel kitaplık yüklenemedi. Yeniden denemek için sayfayı yenileyin.": "Could not load your library. Refresh the page to try again.",
  "Kitap favorilerden çıkarıldı.": "Book removed from favourites.",
  "Kitap favorilere eklendi.": "Book added to favourites.",
  "Kitap favorisi kaydedilemedi. Yeniden deneyin.": "Could not save this favourite. Try again.",
  'Sayfa bağlantıları': 'Page links',
  'Bağlantıyı yeni sekmede aç': 'Open link in a new tab',
  'Kitap içi bağlantıyı aç': 'Open internal book link',
  'Dil / Biçim / Baskı': 'Language / Format / Edition',
  'Sürüm açılamadı': 'Could not open this version',
  'Bu sürüm çevrimdışı kaydedilmemiş': 'This version has not been saved offline',
  'NVDA: NVDA+Shift+F10 ile yerel seçimi açın; Shift+ok ile metni seçin, Alt+Shift+H ile seçim araçlarını açın.': 'NVDA: press NVDA+Shift+F10 to enable native selection; select text with Shift+arrows, then press Alt+Shift+H to open selection tools.',
  'Bildirimler': 'Notifications',
  'Bildirim listesi': 'Notification list',
  'Bildirimleri temizle': 'Clear notifications',
  'Henüz bildirim yok.': 'No notifications yet.',
  'Son 200 bildirim bu oturumda saklanır; çıkışta temizlenir.': 'The last 200 notifications are kept for this session and cleared on sign-out.',
  'Bu not ve vurgusu silinsin mi?': 'Delete this note and its highlight?',
  'j/k veya ←/→ sayfa · / kitapta ara · n notlar · b yer imi · ? yardım · Esc kapat · Alt+Shift+H seçim araçları': 'j/k or ←/→ page · / search in book · n notes · b bookmark · ? help · Esc close · Alt+Shift+H selection tools',
  'Yönetim': 'Admin',
  'Yönetim · Yapay zekâ': 'Admin · AI',
  'Açıklama ve özet özelliği açık': 'Explain and summarise feature is on',
  'Kullanıcı / dakika': 'Per user / minute',
  'Kullanıcı / gün': 'Per user / day',
  'Toplam / gün': 'Total / day',
  'İzinli koleksiyonlar': 'Allowed collections',
  'Hesap numarası, erişim anahtarı ve model adı sunucuda tutulur; burada gösterilmez ve değiştirilemez.': 'The account id, access token and model name are kept on the server; they are not shown or editable here.',
  'Bugünkü kullanım': 'Today\'s usage',
  'Bugün en çok kullananlar': 'Heaviest users today',
  'Son değişiklikler': 'Recent changes',
  'Sunucuda kapalı: yapılandırma eksik ya da LIBREAD_AI_ENABLED açık değil. Panelden açılamaz.': 'Off on the server: configuration is missing or LIBREAD_AI_ENABLED is not on. It cannot be turned on from here.',
  'Şu anda açık ve çalışıyor.': 'On and running.',
  'Panelden kapatılmış.': 'Turned off in this panel.',
  'Bu ayarlar yalnızca platform yöneticisine açık.': 'These settings are only available to the platform administrator.',
  'Yönetim verisi yüklenemedi.': 'Could not load admin data.',
  'Geçersiz değer. Sınırları ve koleksiyon seçimini kontrol edin.': 'Invalid value. Check the limits and the collection selection.',
  'Kaydedilemedi. Biraz sonra tekrar deneyin.': 'Could not save. Try again in a moment.',
  'Kaydedildi': 'Saved',
  'Henüz kullanım yok.': 'No usage yet.',
  'Bugün kullanım yok.': 'No usage today.',
  'Henüz değişiklik yok.': 'No changes yet.',
  'Geçmiş yüklenemedi.': 'Could not load history.',
  'Burada okunabilir metin bulunamadı.': 'No readable text found here.',
  'Ses motoru yanıt vermedi. Tarayıcının ses ayarlarını kontrol edin.': 'The speech engine did not respond. Check your browser voice settings.',
  'Bu cihazda bu dil için ses yok; varsayılan ses kullanılacak.': 'No voice for this language on this device; the default voice will be used.',
  'Seçilen metin': 'Selected text',
  'Açıkla': 'Explain',
  'Panoya al': 'Add to board',
  "Araştırma Panosu'nun gelen kutusuna gönder": 'Send to the Research Board inbox',
  "Alıntı panoya alındı. Araştırma Panosu'nda Gelen kutusunda bulabilirsiniz.": 'Quote added. Find it in the Inbox of your Research Board.',
  "Panoya almak için LibEdge'de oturum açın.": 'Sign in to LibEdge to add it to your board.',
  'Gelen kutusu dolu. Önce panodan bazı öğeleri alın.': 'The inbox is full. Place some items on a board first.',
  'Panoya alınamadı. Biraz sonra tekrar deneyin.': 'Could not add it to the board. Try again in a moment.',
  'Özetle': 'Summarize',
  'Açıklama': 'Explanation',
  'Özet': 'Summary',
  'Yanıt hazırlanıyor…': 'Preparing the answer…',
  'Yapay zekâ yanıtı': 'AI answer',
  'Yapay zekâ tarafından üretildi; yanılabilir. Kaynak metinle karşılaştırın.': 'Generated by AI; it can be wrong. Compare it with the source text.',
  'Açıklamak için en az bir cümle seçin.': 'Select at least one sentence.',
  'Seçim çok uzun; daha kısa bir bölüm seçin.': 'The selection is too long; select a shorter passage.',
  'Bu özellik yalnızca açık erişimli kitaplarda kullanılabilir.': 'This feature is available only for open-access books.',
  'Çok hızlı istek gönderdiniz; biraz bekleyin.': 'Too many requests; please wait a moment.',
  'Önceki istek sürüyor; bitmesini bekleyin.': 'The previous request is still running; please wait.',
  'Bugünkü yapay zekâ hakkınız doldu. Yarın tekrar deneyin.': 'You have used today’s AI allowance. Try again tomorrow.',
  'Yapay zekâ özelliği bugün için kullanım sınırına ulaştı. Yarın tekrar deneyin.': 'The AI feature has reached its limit for today. Try again tomorrow.',
  'Yapay zekâ özelliği şu anda kullanılamıyor.': 'The AI feature is not available right now.',
  'Yapay zekâ yanıt veremedi. Biraz sonra tekrar deneyin.': 'The AI could not answer. Try again in a moment.',
  'Yapay zekâ zamanında yanıt vermedi. Biraz sonra tekrar deneyin.': 'The AI did not answer in time. Try again in a moment.',
  'LibEdge hesabınla giriş yap': 'Sign in with your LibEdge account',
  'Yönetici girişi': 'Administrator sign-in',
  'Seçim': 'Selection',
  'Önce metin seçin': 'Select text first',
  'Seçim araçları (Alt+Shift+H)': 'Selection tools (Alt+Shift+H)',
  'Tek tuş kısayolları': 'Single-key shortcuts',
  'Bölüm': 'Chapter',
  'Sayfaya sığdır': 'Fit page',
  'İçeriğe atla': 'Skip to content',
  'Görünüm': 'Appearance',
  'Okuyucu': 'Reader',
  'EPUB içeriği': 'EPUB content',
  'Katalogda ara': 'Search catalog',
  'Bölüm başlığında ara': 'Search chapters',
  'Kitabın içinde ara': 'Search in book',
  'Notlarda ara': 'Search notes',
  'Vurgu notu': 'Highlight note',
  'Okuyucu:': 'Reader:',
  'Kütüphaneci:': 'Librarian:',
  '· Kütüphaneci:': '· Librarian:',
  'Parola:': 'Password:',
  'E-posta': 'Email',
  'Parola': 'Password',
  'Giriş yap': 'Sign in',
  'Başlık, konu veya tam metin ara…': 'Search title, subject or full text…',
  'bağlanıyor…': 'connecting…',
  'DB modu': 'DB mode',
  'Demo modu': 'Demo mode',
  'bağlantı yok': 'offline',
  'Çıkış': 'Sign out',
  'Okuma katmanı · 14 günlük spike': 'Reading layer · 14-day spike',
  'Katalog, okuyucu, not ve arama.': 'Catalog, reader, notes and search.',
  'Tek çalışan dilim.': 'One working slice.',
  '+ Kitap ekle': '+ Add book',
  'Sonuç yok. Arama terimini değiştirin.': 'No results. Try another term.',
  'Kitabı düzenle': 'Edit book',
  'Kapat': 'Close',
  'Kısayollar': 'Shortcuts',
  'Üretim': 'Production',
  'Geliştirme': 'Development',
  'Destek': 'Support',
  'Başlık': 'Title',
  'Alt başlık': 'Subtitle',
  'Yazarlar (; ile ayırın; "Soyad, Ad")': 'Authors (separate with ; "Last, First")',
  'Kapak görseli (JPG, PNG veya WebP)': 'Cover image (JPG, PNG or WebP)',
  'Seçilen görsel tarayıcınızda küçültülür (en çok 480 piksel genişlik).': 'The image is shrunk in your browser (at most 480 px wide).',
  'Kapağı kaldır': 'Remove the cover',
  'Kapak kaydedilemedi': 'The cover could not be saved',
  'Kapak dönüştürülemedi': 'The cover could not be converted',
  'Kopyalama': 'Copy',
  'İndirme': 'Download',
  'Yazdırma': 'Print',
  'Filigran': 'Watermark',
  'Dil': 'Language',
  'Türkçe': 'Turkish',
  'Yıl': 'Year',
  'Yayıncı': 'Publisher',
  'Konular (; ile ayırın)': 'Subjects (separate with ;)',
  'Sil': 'Delete',
  'Vazgeç': 'Cancel',
  'Kaydet': 'Save',
  'Kitap ekle': 'Add book',
  'PDF veya EPUB dosyası': 'PDF or EPUB file',
  'PDF veya EPUB dosyası (max. 300 MB)': 'PDF or EPUB file (max. 300 MB)',
  'Dosya 300 MB sınırını aşıyor': 'File exceeds the 300 MB limit',
  'Başlık (boşsa dosya adı)': 'Title (filename if empty)',
  'Yükle': 'Upload',
  'Atıf': 'Citation',
  'PDF sayfa numarası': 'PDF page number',
  'PDF dosyasındaki sıra numarası': 'Position in the PDF file',
  'Sayfa (opsiyonel, örn. iv, 42 veya 42-45)': 'Page (optional, e.g. iv, 42 or 42-45)',
  'PDF sayfa etiketi kullanıldı; basılı nüshayla doğrulayın.': 'PDF page label used; verify against the printed copy.',
  'Basılı sayfa eşlemesi yok; PDF sıra numarası kullanıldı.': 'No printed-page mapping; the PDF page position is used.',
  'BibTeX kitap künyesidir; sayfa konumu eklenmez.': 'BibTeX describes the book; the page locator is not included.',
  'Stil': 'Style',
  'Sayfa (opsiyonel, örn. 42 veya 42-45)': 'Page (optional, e.g. 42 or 42-45)',
  'Kopyala': 'Copy',
  'Atıfla kopyala': 'Copy with citation',
  'Taşımak için sürükleyin': 'Drag to move',
  'Atıfla kopyalandı': 'Copied with citation',
  'Metin kopyalandı': 'Text copied',
  'Bu kitapta kopyalama kapalı': 'Copying is disabled for this title',
  'Kopyalanamadı; metni seçip kopyalayın.': 'Could not copy; select the text and copy it manually.',
  'Parola değiştir': 'Change password',
  'Mevcut parola': 'Current password',
  'Yeni parola (en az 8 karakter)': 'New password (min. 8 characters)',
  'Tüm cihazlardan çıkış': 'Sign out everywhere',
  'İçindekiler': 'Contents',
  'Genişliğe sığdır': 'Fit width',
  'Dışa aktar': 'Export',
  'Not': 'Note',
  'Döndür': 'Rotate',
  'Tam ekran': 'Fullscreen',
  'Tema': 'Theme',
  'Alt başlıkları daralt': 'Collapse sub-headings',
  'Alt başlıkları genişlet': 'Expand sub-headings',
  'Standart': 'Standard',
  'Kâğıt': 'Paper',
  'Gece': 'Night',
  'Sistem': 'System',
  'Çevre zemini': 'Surround',
  'Temaya uygun': 'Match theme',
  'Açık gri': 'Light grey',
  'Sıcak krem': 'Warm cream',
  'Koyu gri': 'Dark grey',
  'Çift sayfa': 'Two-page',
  'Sürekli kaydırma': 'Continuous scroll',
  'Yakınlaştır': 'Zoom in',
  'Uzaklaştır': 'Zoom out',
  "Eski isteğin teslimatı bilinmiyor; yeni kayıt oluşturmadan önce notlarınızı kontrol edin": "Delivery of this old request is unknown; check your notes before creating another record",
  "Bu işlemin sunucu kaydı saklama süresi doldu; taslak korunuyor, yeni not olarak kaydedebilirsiniz": "This operation's server record has expired; your draft is preserved and can be saved as a new note",
  "Yerel taslağı kaldır": "Remove local draft",
  "Hesap başka sekmede değişti; yeniden giriş yapın": "The account changed in another tab; sign in again",
  "Çakışma başka sekmede değişti; metniniz düzenleyicide korunuyor": "The conflict changed in another tab; your text remains in the editor",
  "Not çakışması": "Note conflict",
  "Notta çakışma var; iki sürüm de korundu": "This note has a conflict; both versions were kept",
  "Bu cihazdaki taslak": "Draft on this device",
  "Diğer sürüm": "Other version",
  "Not diğer cihazda silinmiş veya bulunamıyor": "The note was deleted on another device or is unavailable",
  "Silme işlemini uygula": "Apply deletion",
  "Yeni not olarak kaydet": "Save as a new note",
  "Bu taslağı kullan": "Use this draft",
  "Diğer sürümü kullan": "Use the other version",
  "Silinmeyi kabul et": "Accept deletion",
  "İkisini de sakla": "Keep both",
  "Önce bekleyen isteğin sonucu doğrulanmalı; bağlantı gelince tekrar deneyin": "The pending request must be confirmed first; retry when connected",
  "Çakışma çözülemedi": "Conflict could not be resolved",
  'Yer imi': 'Bookmark',
  'Yer imi eklendi': 'Bookmark added',
  'Yer imi cihazda kaydedildi; eşitleme bekliyor': 'Bookmark saved on this device; sync pending',
  'Yer imi için giriş yapın': 'Sign in to add a bookmark',
  'Yer imi eklenemedi': 'Bookmark could not be saved',
  'Yer imi çevrimdışı eklenemiyor': 'Bookmark cannot be added offline',
  'Yer imi ekle': 'Add bookmark',
  'PDF indir': 'Download PDF',
  'İndir': 'Download',
  'Notlar': 'Notes',
  'Gezinme paneli': 'Navigation panel',
  'Gezinme': 'Navigation',
  'Okuyucu panelleri': 'Reader panels',
  'Ara': 'Search',
  'Sayfalar': 'Pages',
  'Bölüm başlığında ara…': 'Search chapter titles…',
  'Kitabın içinde ara…': 'Search inside the book…',
  'Tam kelime': 'Whole word',
  'Bulanık': 'Fuzzy',
  'Sayfa hazırlanıyor…': 'Loading page…',
  'Notlar ve vurgular': 'Notes & highlights',
  'Notlarda ara…': 'Search notes…',
  'Tüm renkler': 'All colors',
  'Tümü': 'All',
  'Sarı': 'Yellow',
  'Yeşil': 'Green',
  'Mavi': 'Blue',
  'Pembe': 'Pink',
  'Metin seçip': 'Select text and',
  'ile başlayın.': 'start with',
  'Metin seçip Vurgula ile başlayın.': 'Select text and use Highlight to start.',
  'Filtreye uygun not yok.': 'No notes match the filter.',
  'Sayfa': 'Page',
  'Erişim': 'Access',
  'Erişim grantleri': 'Access grants',
  'Kime': 'Subject',
  'Tüm kurum': 'Whole institution',
  'Tek kullanıcı': 'Single user',
  'Kullanıcı e-postası': 'User email',
  'Kapsam': 'Scope',
  'Grup': 'Group',
  'Yeni grup': 'New group',
  'Grup oluştur': 'Create group',
  'Gruba e-posta': 'Group member email',
  'Üye ekle': 'Add member',
  'Üye çıkar': 'Remove member',
  'Üye çıkarıldı': 'Member removed',
  'Üye çıkarılamadı': 'Could not remove member',
  'Önce bir grup oluşturun/seçin': 'Create or select a group first',
  'Kullanıcı e-postası gerekli': 'User email is required',
  'Kullanıcı bulunamadı': 'User not found',
  'Grup oluşturuldu': 'Group created',
  'Grup oluşturulamadı': 'Could not create group',
  'Üye eklendi': 'Member added',
  'Üye eklenemedi': 'Could not add member',
  'Grant geçmişi': 'Grant history',
  'Son grant işlemleri': 'Recent grant activity',
  'Yayıncı': 'Publisher',
  'Konu': 'Subject',
  'Koleksiyon UUID': 'Collection UUID',
  'Koleksiyon': 'Collection',
  'Başlık UUID': 'Title UUID',
  'Değer': 'Value',
  'Koltuk limiti': 'Seat limit',
  'Aktif oturum': 'Active sessions',
  'Kaynak': 'Source',
  'Manuel': 'Manual',
  'Abonelik': 'Subscription',
  'Deneme': 'Trial',
  'Satın alma': 'Purchase',
  'Grant ekle': 'Add grant',
  'Grant eklendi': 'Grant added',
  'Grant silindi': 'Grant deleted',
  'Grant silinemedi': 'Could not delete grant',
  'Grant silinsin mi?': 'Delete this grant?',
  'Aktif grant yok.': 'No active grants.',
  'Grantlar yüklenemedi.': 'Could not load grants.',
  'Eşleşme': 'Matches',
  'Kurum': 'Institution',
  'Oku': 'Read',
  'Aç': 'Open',
  'Çevrimdışı': 'Offline',
  'Çevrimdışı kitaplar': 'Offline books',
  'Çevrimdışı kitap listesi': 'Offline book list',
  'Çevrimdışı indir': 'Save offline',
  'Çevrimdışı kaydediliyor…': 'Saving offline…',
  'Çevrimdışı kaydedildi': 'Saved offline',
  'Çevrimdışı kaydedilemedi': 'Could not save offline',
  'Çevrimdışı alan yetersiz': 'Not enough offline storage',
  'Depolama alanı yetersiz': 'Not enough storage space',
  'İnternet bağlantısı yok': 'No internet connection',
  'Dosya 300 MB sınırını aşıyor; çevrimdışı kaydedilemez': 'File exceeds the 300 MB limit; cannot save offline',
  'Çevrimdışı kitap yok.': 'No offline books.',
  'Çevrimdışı kopya silinsin mi?': 'Delete the offline copy?',
  'Kullanılan': 'Used',
  'Not rengi': 'Note color',
  'Sayfa alanı': 'Page area',
  'Bölüm listesi': 'Chapter list',
  'Arama sonuçları': 'Search results',
  'Not listesi': 'Note list',
  'Grant listesi': 'Grant list',
  'Yazar yok; editörle biçimlendirildi.': 'No author; formatted with editor.',
  'Yazar bilgisi yok; başlıkla biçimlendirildi.': 'No author; formatted by title.',
  'Yayın yılı yok.': 'No publication year.',
  'Yayıncı bilgisi yok.': 'No publisher.',
  ' · kök': ' · stem',
  ' · yakın': ' · fuzzy',
  ' · tam kelime': ' · whole word',
  'Vurgula': 'Highlight',
  'Vurgu rengi': 'Highlight color',
  'Not (opsiyonel)': 'Note (optional)',
  'Not': 'Note',
  'Atıfla': 'Cite',
  'Kütüphaneye dön': 'Back to the library',
  'Kütüphane': 'Library',
  'Diğer': 'More',
  'Seçim araçları': 'Selection tools',
  'Klavye kısayolları': 'Keyboard shortcuts',
  'Kitap bilgileri': 'Book information',
  'Kitap künyesi': 'Book details',
  'APA, MLA, Chicago, IEEE ve BibTeX biçimlerinde atıf.': 'Citation in APA, MLA, Chicago, IEEE and BibTeX.',
  'Atıf penceresini aç': 'Open the citation window',
  'Yer imlerim': 'My bookmarks',
  'Yer imleri': 'Bookmarks',
  'Yer imleri listesi': 'Bookmark list',
  'Yer imi eklemek için alttaki ☆ düğmesini kullanın.': 'Use the ☆ button below to add a bookmark.',
  'Dışa aktarılacak yer imi yok': 'No bookmarks to export',
  'Metin': 'Text',
  'Yazı tipi': 'Typeface',
  'Kitabın kendisi': 'As in the book',
  'Kitap · Georgia': 'Book · Georgia',
  'Sade · Arial': 'Plain · Arial',
  'Yazı boyutu': 'Text size',
  'Satır aralığı': 'Line spacing',
  'Sık · 1,5': 'Tight · 1.5',
  'Rahat · 1,75': 'Relaxed · 1.75',
  'Geniş · 2': 'Wide · 2',
  'Metin genişliği': 'Text width',
  'Tam': 'Full',
  'Geniş': 'Wide',
  'Orta': 'Medium',
  'Dar': 'Narrow',
  'Yazı ayarlarını sıfırla': 'Reset text settings',
  'Yazı ayarları': 'Text settings',
  'Yazar': 'Author',
  'Yayıncı': 'Publisher',
  'Yayın yılı': 'Year',
  'Dil': 'Language',
  'Biçim': 'Format',
  'Kopyalama': 'Copying',
  'Yazdırma': 'Printing',
  'İndirme': 'Downloading',
  'İzinli': 'Allowed',
  'Kapalı': 'Off',
  'sayfa': 'pages',
  'Notu kaydet': 'Save note',
  'Notunuz': 'Your note',
  'Tamamını göster': 'Show all',
  'Daha az göster': 'Show less',
  'Seçim barını kapat': 'Close selection bar',
  'Vurgu rengini seç': 'Choose highlight color',
  'Bu alıntıyla ilgili düşüncenizi yazın…': 'Write your thought about this passage…',
  'İptal': 'Cancel',
  'Önceki sayfa': 'Previous page',
  'Sonraki sayfa': 'Next page',
  'Önceki sonuç': 'Previous result',
  'Sonraki sonuç': 'Next result',
  'Sayfa numarası': 'Page number',
  '20 sayfa test': '20-page test',
  'Markdown olarak indir': 'Download as Markdown',
  'JSON olarak indir': 'Download as JSON',
  'Yükleniyor…': 'Loading…',
  'Aranıyor…': 'Searching…',
  'EPUB içinde aranıyor…': 'Searching in EPUB…',
  'Sonuç bulunamadı.': 'No results found.',
  'Eşleşen bölüm yok.': 'No matching chapters.',
  'Bu EPUB’ta içindekiler yok.': 'This EPUB has no table of contents.',
  'Vurgu kaydedildi': 'Highlight saved',
  'Vurgu çevrimdışı kaydedildi': 'Highlight saved offline',
  'Not silindi (çevrimdışı)': 'Note deleted (offline)',
  'Vurgu kaydedilemedi': 'Could not save highlight',
  'Kitap silindi': 'Book deleted',
  'Kitap silinemedi': 'Could not delete book',
  'Bu kitapta kopyalama kapalı': 'Copying is disabled for this title',
  'Bu kitapta indirme kapalı': 'Downloading is disabled for this title',
  'PDF indirildi': 'PDF downloaded',
  'EPUB indirildi': 'EPUB downloaded',
  'PDF indirilemedi': 'Could not download PDF',
  'EPUB indirilemedi': 'Could not download EPUB',
  'E-posta veya parola hatalı.': 'Incorrect email or password.',
  'Giriş yapılamadı.': 'Could not sign in.',
  'Bu dosya zaten yüklü': 'This file is already uploaded',
  'Kitap eklendi': 'Book added',
  'Düzenle': 'Edit',
  'Açık tema': 'Light theme',
  'Koyu tema': 'Dark theme',
  'Sepia tema': 'Sepia theme',
  'Notu düzenle': 'Edit note',
  'Etiketler (; ile ayırın)': 'Tags (separate with ;)',
  'Rengi değiştir': 'Change color',
  'Atıf kopyalandı': 'Citation copied',
  'Katalog yüklenemedi': 'Could not load catalog',
  'Kitap yüklenemedi': 'Could not upload book',
  'Bu işlem için yetkiniz yok': 'You do not have permission for this action',
  'Sunucuya ulaşılamadı.': 'Could not reach the server.',
  'Künye güncellendi': 'Metadata updated',
  'Künye güncellenemedi': 'Could not update metadata',
  'Bu kitap ortak katalogda; künyesi buradan değiştirilemez': 'This book is in the shared catalogue; its record cannot be changed here',
  'Not güncellendi': 'Note updated',
  'Not güncellenemedi': 'Could not update note',
  'Not metni': 'Note text',
  'Etiketler': 'Tags',
  'Not cihazda kaydedildi; eşitleme bekliyor': 'Note saved on this device; sync pending',
  'Eşitleme bekliyor': 'Sync pending',
  'Bu eski yerel notun hesabı doğrulanamıyor. Önce JSON olarak dışa aktarın.': 'The account for this legacy local note cannot be verified. Export it as JSON first.',
  'Yer imi kaldırıldı': 'Bookmark removed',
  'Yer imi bu cihazdan kaldırıldı': 'Bookmark removed from this device',
  'Not bu cihazdan kaldırıldı': 'Note removed from this device',
  'Yer imini kaldır': 'Remove bookmark',
  'Yalnızca yüklenen kitaplar silinebilir': 'Only uploaded titles can be deleted',
  'Yalnızca platforma yüklenen kitaplar silinebilir': 'Only platform-managed titles can be deleted',
  'Tüm cihazlardaki oturumlar kapatılsın mı?': 'Sign out of all devices?',
  'Yeni parola en az 8 karakter olmalı.': 'New password must be at least 8 characters.',
  'Mevcut parola hatalı.': 'Current password is incorrect.',
  'Parola değiştirildi; yeniden giriş yapın.': 'Password changed; sign in again.',
  'Parola değiştirilemedi.': 'Could not change password.',
  'Demo modunda parola değiştirilemez.': 'Password cannot be changed in demo mode.',
  'Başlık boş olamaz': 'Title cannot be empty',
  'Başlıksız': 'Untitled',
  'Bu PDF’te içindekiler bulunamadı.': 'No table of contents found in this PDF.',
  'Bu PDF’te içindekiler bulunamadı. Sayfa numarası girerek veya aşağıdaki listeden gidebilirsiniz.': 'No table of contents found in this PDF. Enter a page number or use the list below.',
  'Geçersiz sayfa numarası': 'Invalid page number',
  'Sayfa aralığı dışında': 'Page out of range',
  'Sürekli kaydırma açılamadı': 'Could not open continuous scroll',
  'Tam ekran başlatılamadı': 'Could not start fullscreen',
  'Performans testi tamamlanamadı': 'Performance test could not complete',
  'İndiriliyor…': 'Downloading…',
  'Önce bir PDF veya EPUB seçin': 'Choose a PDF or EPUB first',
  'az önce': 'just now',
  'j/k veya ←/→ sayfa · / kitapta ara · n notlar · b yer imi · ? yardım · Esc kapat': 'j/k or ←/→ page · / search in book · n notes · b bookmark · ? help · Esc close',
  'Geçersiz sayfa numarası': 'Invalid page number',
  'Metin panoya kopyalandı. Ctrl+V ile yapıştırabilirsiniz.': 'Text copied. Paste with Ctrl+V.',
  'Metin ve atıf panoya kopyalandı. Ctrl+V ile yapıştırabilirsiniz.': 'Text and citation copied. Paste with Ctrl+V.',
  'Otomatik kopyalanamadı. Aşağıdaki metni Ctrl+C ile kopyalayın.': 'Could not copy automatically. Copy the text below with Ctrl+C.',
  'Kopyalanacak metin ve atıf': 'Text and citation to copy',
  'EPUB yüklenemedi': 'Could not load EPUB',
  'Koleksiyonlar': 'Collections',
  'Eserler ve formatlar': 'Works and formats',
  'Erişim teşhisi': 'Access diagnosis',
  'Teşhis et': 'Diagnose',
  'Kullanıcı': 'User',
  'Eser': 'Work',
  'Yenile': 'Refresh',
  'Hesaplanıyor…': 'Calculating…',
  'Teşhis alınamadı': 'Diagnosis failed',
  'Salt okunur: koleksiyon oluşturma ve eser ekleme/çıkarma API’si henüz yok.': 'Read-only: the collection create/add/remove API does not exist yet.',
  'Yazma API’si yok': 'No write API',
  'Eser ekle': 'Add work',
  'Eser çıkar': 'Remove work',
  'Koleksiyona ekle': 'Add to collection',
  'Koleksiyondan çıkar': 'Remove from collection',
  'Koleksiyonsuz': 'No collection',
  'Koleksiyon yok.': 'No collections.',
  'eksik': 'missing',
  'eser': 'works',
  'İpuçları': 'Hints',
  'kapsıyor': 'covers',
  'kapsamıyor': 'does not cover',
  'Salt okunur görünüm. Kurum sınırı: yalnız bu kurum ve global eserler.': 'Read-only view. Tenant boundary: this institution and global works only.',
  'Yönetim · Koleksiyonlar ve erişim': 'Administration · Collections and access',
  'Yönetim bölümleri': 'Administration sections',
  'Koleksiyon düzenleme: oluşturma, yeniden adlandırma ve eser ekleme/çıkarma açık. Grant’ler otomatik değişmez.': 'Collection editing: create, rename, add/remove works is open. Grants do not change automatically.',
  'Koleksiyon oluştur': 'Create collection',
  'Koleksiyon oluşturuldu.': 'Collection created.',
  'Koleksiyon adı gerekli.': 'Collection name is required.',
  'Koleksiyon veya eser bulunamadı.': 'Collection or work was not found.',
  'Koleksiyon güncellendi.': 'Collection updated.',
  'Koleksiyon adı': 'Collection name',
  'Adı kaydet': 'Save name',
  'Koleksiyon seç': 'Choose collection',
  'Eser koleksiyona eklendi.': 'Work added to collection.',
  'Eser koleksiyondan çıkarıldı; eser silinmedi.': 'Work removed from collection; the work was not deleted.',
  'Format etiketi yalnız gerçek asset kaydını gösterir; her eser için iki format zorunlu değildir.': 'Format badges reflect actual asset rows only; both formats are not required for every work.',
  'yok': 'absent',
  'açılabilir': 'openable',
  'erişim kısıtlı': 'access restricted',
  'kayıtlı · dosya bağlı değil': 'registered · file not linked',
  'var · erişim kısıtlı': 'present · access restricted',
  'var · açılabilir': 'present · openable',
  'var · dosya bağlı': 'present · file linked',
  'var · dosya bağlı değil': 'present · file not linked',
  'içerik erişimi açık': 'content access open',
  'içerik erişimi kısıtlı': 'content access restricted',
  'Kullanıcı erişimi ayrı teşhis sekmesinde gösterilir.': 'User access is shown separately in the diagnosis tab.',
  'Format etiketi yalnız gerçek asset kaydını gösterir; her eser için iki format zorunlu değildir. Kullanıcı erişimi ayrı teşhis sekmesinde gösterilir.': 'Format badges reflect actual asset rows only; both formats are not required for every work. User access is shown separately in the diagnosis tab.',
  'Kurum sınırı: yalnız bu kurum ve global eserler. Global katalog sahipliği değiştirilemez.': 'Tenant boundary: this institution and global works only. Global catalogue ownership cannot be changed.',
  'Koleksiyondan çıkarmak eseri veya dosyayı silmez. Koleksiyon kapsamlı grant’ler bu değişiklikten etkilenebilir; grant kaydı otomatik değişmez.': 'Removing from a collection does not delete the work or file. Collection-scoped grants may be affected; the grant record is not changed automatically.',
  'Koleksiyon düzenleme henüz kullanıma açık değil': 'Collection editing is not available yet',
  'İşlem tamamlanamadı': 'The operation could not be completed',
  'Belgelerim': 'My documents',
  'Belgelerim (yerel belgeler) açık': 'My documents (local documents) on',
  'Belgelerim — bu cihazda': 'My documents — on this device',
  'Belge dosyası (PDF veya EPUB)': 'Document file (PDF or EPUB)',
  'Kayıt biçimi': 'Save mode',
  'Bu oturumda aç': 'Open for this session',
  'Bu cihazda sakla': 'Save on this device',
  'Cihazdan aç': 'Open from device',
  'Yedek dışa aktar': 'Export backup',
  'Belge dosyalarını da pakete dahil et': 'Include document files in the package',
  'Yedeği geri yükle': 'Restore backup',
  'Yerel belgeler': 'Local documents',
  'Yerel veriler': 'Local data',
  'Kaydı kaldır': 'Remove record',
  'Yeniden bağla': 'Re-link',
  'Bu oturumda': 'This session',
  'Bu cihazda': 'On this device',
  'dosya yeniden bağlanmalı': 'file must be re-linked',
  'Aç': 'Open',
  'Bu cihazda kayıtlı yerel belge yok.': 'No local documents are saved on this device.',
  'Belgeler bu cihazda kalır. Notlar tarayıcı verisiyle birlikte silinebilir; yedek alın.': 'Documents stay on this device. Notes can be lost with browser data; make a backup.',
  'Belgelerim kapalı. Kayıtlı belgelerinizi dışa aktarabilir veya kaldırabilirsiniz.': 'My documents is off. You can still export or remove saved documents.',
  'Belgelerim şu anda platform yöneticisi tarafından kapalı.': 'My documents is currently disabled by the platform administrator.',
  'Belgelerim açık; cihazdaki belgeler ve notlar yerel kalır.': 'My documents is on; device documents and notes stay local.',
  'Belgelerim kapalı. Kapatmak cihazdaki belge ve notları silmez.': 'My documents is off. Turning it off does not delete device documents or notes.',
  'Belgelerim ayarı okunamadı; güvenli varsayılan kapalı.': 'The My documents setting could not be read; safe default is off.',
  'Belgelerim ayarı kaydedilemedi.': 'The My documents setting could not be saved.',
  'Yerel depolama dolu.': 'Local storage is full.',
  'Yerel depolama dolu; belge kaydedilemedi.': 'Local storage is full; the document could not be saved.',
  'Yerel belgeler okunamadı.': 'Local documents could not be read.',
  'Belge açılamadı.': 'The document could not be opened.',
  'Yerel yedek dışa aktarıldı.': 'Local backup exported.',
  'Yerel yedek oluşturulamadı.': 'The local backup could not be created.',
  'Yerel yedek geri yüklendi. Dosyalar pakette değilse yeniden bağlayın.': 'Local backup restored. Re-link if the files were not included.',
  'Yedek geçersiz veya içe aktarılamadı.': 'The backup is invalid or could not be imported.',
  'Dosya bu cihazda bulunamadı; “Yeniden bağla” ile aynı dosyayı seçin.': 'The file was not found on this device; choose it again with “Re-link”.',
  'Seçilen dosya farklı; eski notlar uygulanmadı.': 'The selected file is different; old notes were not applied.',
  'Dosya yeniden bağlanamadı.': 'The file could not be re-linked.',
  'Yerel kayıt kaldırılsın mı? Kaynak dosyanız silinmez.': 'Remove the local record? Your source file will not be deleted.',
  'Yerel not kaldırıldı': 'Local note removed',
  'Yerel not kaldırılamadı': 'Local note could not be removed',
  'Yerel depolama dolu; konum kaydedilemedi.': 'Local storage is full; reading position was not saved.',
};

const PATTERNS = [
  [/^Çok fazla indirme isteği; (\d+) saniye sonra tekrar deneyin\.$/, 'Too many download requests; try again in $1 seconds.'],
  [/^Sayfa (\d+) \/ (\d+)$/, 'Page $1 / $2'],
  [/^Sayfa (\d+)$/, 'Page $1'],
  [/^Sayfa (\d+) · Yer imi$/, 'Page $1 · Bookmark'],
  [/^Sayfa (\d+) · (\d+) eşleşme$/, 'Page $1 · $2 matches'],
  [/^Sayfa (.+)$/, 'Page $1'],
  [/^Sayfa (\d+)-(\d+) \/ (\d+)$/, 'Pages $1-$2 / $3'],
  [/^Bölüm (\d+)$/, 'Chapter $1'],
  [/^Bölüm (\d+) · (\d+) eşleşme$/, 'Chapter $1 · $2 matches'],
  [/^(\d+) sonuç$/, '$1 results'],
  [/^(\d+)\+ sonuç$/, '$1+ results'],
  [/^(\d+) sonuç · dizin$/, '$1 results · index'],
  [/^(\d+) eşleşme$/, '$1 matches'],
  [/^(.+) · EPUB · (\d+) bölüm$/, '$1 · EPUB · $2 chapters'],
  [/^· EPUB · (\d+) bölüm$/, '· EPUB · $1 chapters'],
  [/^EPUB · (\d+) bölüm$/, 'EPUB · $1 chapters'],
  [/^(\d+) \/ (\d+)$/, '$1 / $2'],
  [/^(\d+) başlık$/, '$1 titles'],
  [/^(\d+) kitap$/, '$1 books'],
  [/^(\d+) gün önce$/, '$1 days ago'],
  [/^(\d+) sa önce$/, '$1 hr ago'],
  [/^(\d+) dk önce$/, '$1 min ago'],
  [/^Aranıyor… (\d+) \/ (\d+)$/, 'Searching… $1 / $2'],
  [/^Aynı anda en fazla (\d+) oturum açılabilir\. Önce bir cihazdan çıkış yapın\.$/, 'At most $1 sessions can be open. Sign out on one device first.'],
  [/^Kurumun eşzamanlı oturum limiti \((\d+)\) dolu\. Önce bir cihazdan çıkış yapın\.$/, 'The institution seat limit ($1) is full. Sign out on one device first.'],
  [/^EPUB yüklenemedi: (.+)$/, 'Could not load EPUB: $1'],
  [/^Dışa aktarma: (.+)$/, 'Export: $1'],
  [/^⟳ Döndür$/, '⟳ Rotate'],
  [/^⛶ Tam ekran$/, '⛶ Fullscreen'],
  [/^Oluşturuldu: (.+) · Düzenlendi: (.+)$/, 'Created: $1 · Edited: $2'],
  [/^Oluşturuldu: (.+)$/, 'Created: $1'],
  [/^(.+) kitabını oku$/, 'Read $1'],
  [/^“(.+)” kalıcı olarak silinsin mi\? Notlar ve ilerleme de silinir\.$/, 'Delete “$1” permanently? Notes and progress will also be deleted.'],
];

const SKIP = 'script, style, code, .book-title, .book-meta, .note-text, .cite-output, .card-title, .card-author, .card-sub, .card-subject, .cover .title, .cover .author, .textLayer, .pdfViewer, .epub-view, iframe, textarea, #readerTitle, #readerMeta, [data-no-i18n]';

// Keep the Turkish source for in-place TR/EN switching. Text nodes and attributes
// created before the first translation are restorable; changing language must not
// reload the page, the open document, its position or a note draft.
const ORIGINAL_TEXT = new WeakMap();
const ORIGINAL_ATTR = new WeakMap();
const ORIGINAL_HTML = new WeakMap();

const HTML_STRINGS = {
  heroEyebrow: {
    tr: 'LibRead · Açık erişimli akademik kitaplar',
    en: 'LibRead · Open-access academic books',
  },
  heroTitle: {
    tr: 'Açık erişimli akademik kitapları keşfedin.<br />Okuyun, not alın.',
    en: 'Discover open-access academic books.<br />Read and take notes.',
  },
  heroLede: {
    tr: 'LibEdge hesabınızla giriş yapın; kitapları PDF ve EPUB olarak okuyun, metinleri işaretleyin ve notlarınızı tek yerde toplayın.',
    en: 'Sign in with your LibEdge account to read books as PDF and EPUB, highlight passages and keep your notes in one place.',
  },
};

let lang = 'tr';

// A local label avoids translating book content that equals the short word.
export function libraryText(key) {
  const labels = { favorites: { tr: 'Favoriler', en: 'Favourites' } };
  return labels[key]?.[lang] || key;
}

export function getLang() {
  return lang;
}

export function initializeLanguage() {
  let entryLang = '';
  try {
    const url = new URL(window.location.href);
    const requested = (url.searchParams.get('lang') || '').trim().toLowerCase().split(/[-_]/)[0];
    if (requested === 'tr' || requested === 'en') entryLang = requested;
    // Entry domains (ekutuphane) pass ?lang=tr|en. Remove it after reading it,
    // including invalid values, but keep every other query parameter and hash.
    if (url.searchParams.has('lang')) {
      url.searchParams.delete('lang');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  } catch { /* private mode or unavailable URL API */ }
  let saved = entryLang || 'tr';
  try {
    if (entryLang) localStorage.setItem('uiLang', entryLang);
    saved = localStorage.getItem('uiLang') || saved;
  } catch { /* private mode */ }
  lang = saved === 'en' ? 'en' : 'tr';
  document.documentElement.lang = lang;
  translateDom(document.body);
  document.title = lang === 'en' ? 'E-Library' : 'E-Kütüphane';
  updateLanguageControls();
}

function updateLanguageControls() {
  for (const button of document.querySelectorAll('[data-lang-toggle]')) {
    button.textContent = lang === 'en' ? 'TR' : 'EN';
    button.setAttribute('aria-label', lang === 'en' ? 'Türkçeye geç' : 'Switch to English');
  }
  for (const button of document.querySelectorAll('[data-reader-lang-toggle]')) {
    button.textContent = lang === 'en' ? 'TR' : 'EN';
    button.setAttribute('aria-label', lang === 'en' ? 'Türkçeye geç' : 'Switch to English');
    button.title = lang === 'en' ? 'Türkçeye geç' : 'Switch to English';
  }
}

function restoreDom(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const original = ORIGINAL_TEXT.get(node);
    if (original !== undefined) {
      const translated = translateString(original.trim(), 'en');
      if (node.nodeValue.trim() === translated) node.nodeValue = original;
    }
    node = walker.nextNode();
  }
  for (const element of root.querySelectorAll('[placeholder], [title], [aria-label]')) {
    const originals = ORIGINAL_ATTR.get(element);
    if (!originals) continue;
    for (const [attr, original] of Object.entries(originals)) {
      if (element.getAttribute(attr) === translateString(original, 'en')) element.setAttribute(attr, original);
    }
  }
  for (const element of root.querySelectorAll('[data-i18n]')) {
    const original = ORIGINAL_HTML.get(element);
    if (original !== undefined) element.innerHTML = original;
  }
}

// In-place language change for the open reader. It updates controls only and never
// touches PDF text layers, EPUB iframes, notes, textareas or the current URL.
export function setLanguage(next) {
  const target = next === 'en' ? 'en' : 'tr';
  if (target === lang) return lang;
  restoreDom(document.body);
  lang = target;
  document.documentElement.lang = lang;
  try { localStorage.setItem('uiLang', lang); } catch { /* private mode */ }
  if (lang === 'en') translateDom(document.body);
  document.title = lang === 'en' ? 'E-Library' : 'E-Kütüphane';
  updateLanguageControls();
  return lang;
}

export function toggleLanguage() {
  try { localStorage.setItem('uiLang', lang === 'en' ? 'tr' : 'en'); } catch { /* noop */ }
  window.location.reload();
}

export function translateString(value, language = lang) {
  if (language !== 'en') return value;
  const text = String(value ?? '');
  if (DICT[text]) return DICT[text];
  for (const [pattern, replacement] of PATTERNS) {
    if (pattern.test(text)) return text.replace(pattern, replacement);
  }
  return text;
}

export function t(value) {
  return translateString(value);
}

export function translateDom(root = document.body) {
  if (!root) return;
  for (const element of root.querySelectorAll('[data-i18n]')) {
    const entry = HTML_STRINGS[element.dataset.i18n];
    if (!entry || lang !== 'en') continue;
    if (!ORIGINAL_HTML.has(element)) ORIGINAL_HTML.set(element, element.innerHTML);
    element.innerHTML = entry.en;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let node = walker.nextNode();
  while (node) {
    nodes.push(node);
    node = walker.nextNode();
  }
  for (const textNode of nodes) {
    const parent = textNode.parentElement;
    if (!parent || parent.closest(SKIP)) continue;
    const source = ORIGINAL_TEXT.get(textNode) ?? textNode.nodeValue;
    if (!ORIGINAL_TEXT.has(textNode)) ORIGINAL_TEXT.set(textNode, source);
    const trimmed = source.trim();
    const translated = translateString(trimmed);
    if (translated !== trimmed) {
      const start = source.indexOf(trimmed);
      textNode.nodeValue = source.slice(0, start) + translated + source.slice(start + trimmed.length);
    }
  }
  for (const element of root.querySelectorAll('[placeholder], [title], [aria-label]')) {
    if (element.closest(SKIP)) continue;
    let originals = ORIGINAL_ATTR.get(element);
    if (!originals) { originals = {}; ORIGINAL_ATTR.set(element, originals); }
    for (const attr of ['placeholder', 'title', 'aria-label']) {
      const current = element.getAttribute(attr);
      if (!current) continue;
      if (!(attr in originals)) originals[attr] = current;
      const value = originals[attr];
      const translated = translateString(value);
      if (translated !== value) element.setAttribute(attr, translated);
    }
  }
}





