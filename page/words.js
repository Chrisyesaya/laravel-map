// The words of the map in other languages. The analyser writes English, and so do --json and the command line. What is
// shown on the screen goes through say(). A sentence without a translation stays in English, so nothing is ever left out.

/** Sentences as they are. */
const EXACT = {
  // the page
  "Check input": "Cek input", Permission: "Izin", Read: "Baca", Add: "Tambah", Change: "Ubah", Delete: "Hapus", If: "Jika", Otherwise: "Selain itu", Repeat: "Ulangi", Transaction: "Transaksi",
  Calls: "Panggil", Job: "Job", Event: "Event", Observer: "Observer", Message: "Pesan", "Other service": "Layanan lain", Stop: "Berhenti", Answer: "Jawab", Leave: "Keluar", "Not certain": "Belum pasti", Note: "Catatan",
  "Tables and columns": "Tabel dan kolom", Steps: "Langkah", Reads: "Dibaca", Changes: "Diubah", "Answers with": "Dikirim", Deletes: "Dihapus", rows: "baris", "rows, without naming a column": "baris, tanpa menyebut kolom",
  reads: "baca", changes: "ubah", read: "dibaca", changed: "diubah", "in the answer": "dikirim", then: "maka", "inside the transaction": "di dalam transaksi", "each time": "tiap putaran",
  "Changes nothing.": "Tidak mengubah apa pun.", "No change was found, but not everything here is certain.": "Tidak ditemukan perubahan, tapi tidak semua bagian di sini pasti.", "Adds to a table that the project does not name.": "Menambah ke tabel yang tidak disebut di proyek.",
  "Nothing was found in the method itself.": "Tidak ada yang ditemukan di method-nya sendiri.", "Nothing was found in this API.": "Tidak ada yang ditemukan di API ini.",
  "No API was found.": "Tidak ada API yang ditemukan.", "No table was found in this project.": "Tidak ada tabel yang ditemukan di proyek ini.", "This API uses no table that is known.": "API ini tidak memakai tabel yang dikenal.",
  "Show all tables": "Tampilkan semua tabel", "Show all columns": "Tampilkan semua kolom", Fit: "Paskan", "Full screen": "Layar penuh", "Exit full screen": "Keluar dari layar penuh", "← Back": "← Kembali",
  "foreign key in the migrations": "foreign key di migration", "join in a query, without a foreign key": "join di query, tanpa foreign key",
  "The marked part is only there in some cases.": "Bagian yang ditandai hanya ada di kondisi tertentu.", "after an error": "setelah error",
  Next: "Berikutnya", Previous: "Sebelumnya", Show: "Tampilkan", "No API": "Tidak ada API", "All columns": "Semua kolom", "No model": "Tanpa model", Tables: "Tabel", APIs: "API", Search: "Cari", Column: "Kolom", Language: "Bahasa",
  "Changes it": "Mengubahnya", "Deletes from it": "Menghapus isinya", "Reads it": "Membacanya", "Sends it in the answer": "Mengirimnya di jawaban",
  "No migration makes this table, so only the columns that the code names are listed.": "Tabel ini tidak dibuat oleh migration, jadi hanya kolom yang disebut di kode yang tercantum.",
  "Address, controller or table": "Alamat, controller, atau tabel", "Table or column": "Tabel atau kolom", "Clear the search": "Hapus pencarian", "Partly uncertain": "Sebagian belum pasti", "partly uncertain": "sebagian belum pasti", "Without a controller": "Tanpa controller",
  "Middleware and constructors of controllers run before many APIs, so they are listed here once.": "Middleware dan constructor controller berjalan sebelum banyak API, jadi dicantumkan sekali di sini.",
  "No API was found that leads here: a command, scheduled work, code that nothing calls, or a call that could not be followed.": "Tidak ada API yang mengarah ke sini: bisa command, tugas terjadwal, kode yang tidak dipanggil, atau panggilan yang tidak bisa diikuti.",
  "Relationship diagram. Arrow keys move, plus and minus zoom, 0 fits everything. Tab goes through the tables.": "Diagram relasi. Tombol panah menggeser, plus dan minus memperbesar, 0 memaskan semuanya. Tab berpindah antar tabel.",
  // the extension
  "Open Map": "Buka peta", "Reading was stopped. This is the map from before it. Changes are not read until you choose Read Project Again.": "Pembacaan dihentikan. Ini peta sebelum itu. Perubahan tidak dibaca sampai kamu memilih Read Project Again.",
  "The last change could not be read. This is the map from before it.": "Perubahan terakhir tidak bisa dibaca. Ini peta sebelum itu.", "Routes without a controller": "Route tanpa controller",
  "No API was found in the routes folder.": "Tidak ada API di folder routes.", "No Laravel project is open.": "Tidak ada proyek Laravel yang terbuka.",
  "The project is still being read. The side bar of Laravel Map shows how far it is.": "Proyeknya masih dibaca. Sidebar Laravel Map menunjukkan sudah sampai mana.", "Read Project": "Baca proyek",
  "Reading was stopped, so there is no map yet.": "Pembacaan dihentikan, jadi petanya belum ada.", "The project could not be read. See Output, Laravel Map.": "Proyeknya tidak bisa dibaca. Lihat Output, Laravel Map.",
  "All tables": "Semua tabel", "Show in Laravel Map": "Tampilkan di Laravel Map", "Address, controller, table or column": "Alamat, controller, tabel, atau kolom",
  "The page contains parts of your code": "Halamannya memuat sebagian kodemu", "Open in Browser": "Buka di browser", "The map was saved. It contains parts of your code, so share it with care.": "Peta tersimpan. Isinya memuat sebagian kodemu, jadi hati-hati membagikannya.",
  "Laravel project": "Proyek Laravel", "adds to a table without a known name, ": "menambah ke tabel yang namanya tidak diketahui, ",
  // steps
  otherwise: "selain itu", "All or nothing": "Semua berhasil atau semua dibatalkan", "Skip the rest of this part": "Lewati sisa bagian ini", "Let the request pass": "Loloskan request", "Stop here": "Berhenti di sini",
  "Answer with a page": "Jawab dengan halaman", Redirect: "Alihkan ke alamat lain", "Send a message": "Kirim pesan", "Find the user": "Cari user", "Find the user, and log in": "Cari user, lalu masukkan ke sesi",
  "Create an API token": "Buat token API", "Create an API token (table of Laravel Sanctum or Passport)": "Buat token API (tabel milik Laravel Sanctum atau Passport)", "Store the notification": "Simpan notifikasi",
  "Keep a token for a new password": "Simpan token untuk password baru", "Check and remove the token for a new password": "Cek lalu hapus token untuk password baru",
  "Remember the user on this device, with a token when there is none": "Ingat user di perangkat ini, dengan token kalau belum ada", "Forget the user who is remembered": "Lupakan user yang diingat",
  "Save the password again, which ends the other sessions": "Simpan ulang password, supaya sesi lain berakhir", "Set the time of the last change": "Perbarui waktu perubahan terakhir",
  "Set the time of the last change, since this belongs to it": "Perbarui waktu perubahan terakhir, karena ini miliknya", "Looked up inside this query": "Dicari di dalam query ini", "See which ones belong together": "Lihat mana yang berpasangan",
  "A function, later in the queue": "Sebuah fungsi, nanti di antrean",
  // what is not known
  "A join uses a table that is not written out": "Sebuah join memakai tabel yang tidak ditulis langsung", "A piece of SQL is put together while running": "Sebagian SQL disusun saat berjalan", "A query inside this one is put together while running": "Query di dalamnya disusun saat berjalan",
  "The database is used without Laravel here, and this SQL is not read": "Di sini database dipakai tanpa Laravel, dan SQL-nya tidak dibaca", "This SQL is put together while running": "SQL ini disusun saat berjalan",
  "The columns are not written out": "Kolomnya tidak ditulis langsung", "SQL without a table that can be recognized": "SQL tanpa tabel yang bisa dikenali", "The rules are put together while running": "Aturannya disusun saat berjalan",
  "The table of a model is changed while running": "Tabel sebuah model diganti saat berjalan", "push() also saves the relations that are loaded, and what changed in them is not followed": "push() juga menyimpan relasi yang sudah dimuat, dan perubahannya tidak diikuti",
  "This function is handed on, and may use a table. What runs it is not in the project": "Fungsi ini diserahkan ke kode lain dan mungkin memakai tabel. Yang menjalankannya tidak ada di proyek",
  "A route group is loaded from a place that is not written out": "Sebuah grup route dimuat dari tempat yang tidak ditulis langsung", "A resource route is not written out": "Sebuah resource route tidak ditulis langsung",
  "A route has a prefix that is not written out": "Sebuah route punya prefix yang tidak ditulis langsung", "A route has an address that is not written out": "Sebuah route punya alamat yang tidak ditulis langsung",
  "A route has a namespace that is not written out, so its controllers may be others": "Sebuah route punya namespace yang tidak ditulis langsung, jadi controller-nya bisa berbeda",
  "Routes are made with something that is not known to be the router, so they are not listed": "Ada route yang dibuat dengan sesuatu yang tidak dikenali sebagai router, jadi tidak dicantumkan",
};
/** What can be "chosen while running". */
const CHOSEN = {
  "The column": "Kolomnya", "The columns": "Kolom-kolomnya", "More columns": "Kolom lainnya", "The connection": "Koneksinya", "The event": "Event-nya", "The function that runs here": "Fungsi yang berjalan di sini", "The job": "Job-nya",
  "The name of a variable": "Nama variabelnya", "The name of the table": "Nama tabelnya", "The parts of the pipeline": "Bagian-bagian pipeline-nya", "The scopes of a query": "Scope query-nya", "The table in this SQL": "Tabel di SQL ini",
  "The table of a query inside this one": "Tabel query di dalamnya", "What makes the answer from the rows": "Yang menyusun jawaban dari baris-barisnya", "Which Livewire component is shown here": "Komponen Livewire yang tampil di sini",
  "Which component is shown here": "Komponen yang tampil di sini", "Which page is shown here": "Halaman yang tampil di sini",
};
const COUNTED = { table: "tabel", place: "bagian", step: "langkah", API: "API", "other API": "API lain", method: "method", column: "kolom", reference: "rujukan" };

const KEPT = { trigger: "Trigger", procedure: "Procedure", function: "Function" };

/** Sentences with something in them, from the longest to the shortest. $1 is put in as it is, and *1 is translated in turn. */
const PATTERNS = [
  // the page and the extension
  [/^Before it: (\d+) steps? of middleware or the constructor$/, "Sebelumnya: $1 langkah dari middleware atau constructor"],
  [/^Before it: (\d+) steps? of middleware or the constructor, with (\d+) places? that could not be followed for certain$/, "Sebelumnya: $1 langkah dari middleware atau constructor, $2 di antaranya tidak bisa diikuti dengan pasti"],
  [/^(\d+) places? (?:is|are) not certain$/, "$1 bagian belum pasti"], [/^(\d+) places? could not be read$/, "$1 bagian tidak bisa dibaca"],
  [/^(\d+) places? that runs? before APIs (?:is|are) not certain$/, "$1 bagian yang berjalan sebelum API belum pasti"], [/^(\d+) methods? uses? tables outside the APIs$/, "$1 method memakai tabel di luar API"],
  [/^, line (\d+)$/, ", baris $1"], [/^(\d+) of (\d+)$/, "$1 dari $2"], [/^Nothing matches “([^]*)”\. $/, "Tidak ada yang cocok dengan “$1”. "], [/^, after ([^]*)$/, ", setelah $1"], [/^, before (\d+) APIs?$/, ", sebelum $1 API"],
  [/^Middleware also uses it before (\d+) other APIs?\.$/, "Middleware juga memakainya sebelum $1 API lain."], [/^Middleware changes it before (\d+) APIs?\.$/, "Middleware mengubahnya sebelum $1 API."], [/^Middleware changes (.+) before (\d+) APIs?\.$/, "Middleware mengubah $1 sebelum $2 API."],
  [/^Changes ([\w ]+)$/, "Mengubah $1"], [/^Reads ([\w ]+)$/, "Membaca $1"], [/^Sends (.+) in its answer$/, "Mengirim $1 di jawabannya"], [/^(Model \S+|No model)(?:, (.+?))?\. Used by (\d+) APIs?\.$/, (m, model, place, n) => `${say(model)}${place ? `, ${place}` : ""}. Dipakai ${n} API.`],
  [/^Open (.+), line (\d+)(, in VS Code)?$/, (m, file, line, code) => `Buka ${file}, baris ${line}${code ? ", di VS Code" : ""}`],
  [/^(\d+) places? could not be read\. See Output, Laravel Map\.$/, "$1 bagian tidak bisa dibaca. Lihat Output, Laravel Map."], [/^Reading (.+): (\d+) of (\d+) APIs$/, "Membaca $1: $2 dari $3 API"], [/^Reading (.+)$/, "Membaca $1"],
  [/^([^ ]+) could not be opened\. Was it moved\? Read the project again\.$/, "$1 tidak bisa dibuka. Apakah dipindah? Baca lagi proyeknya."],
  [/^(At most one|Any number) per (.+), (optional|required)$/, (m, how, table, must) => `${how === "Any number" ? "Bisa banyak" : "Paling banyak satu"} per ${table}, ${must === "optional" ? "boleh kosong" : "wajib diisi"}`],
  // what comes behind a sentence
  [/^([^]+) (by a column chosen in [^]+?)( and lock the rows)?$/, (m, first, by, lock) => `${say(first)}${lock ? " dan kunci barisnya" : ""}, menurut kolom yang dipilih di ${by.slice(22).replaceAll(", by a column chosen in ", " dan ")}`],
  [/^([^]+) and lock the rows$/, "*1 dan kunci barisnya"], [/^([^]+), or answer 404$/, "*1, atau jawab 404"], [/^([^]+), page by page$/, "*1, per halaman"], [/^([^]+): which ones belong together$/, "*1: mana yang berpasangan"], [/^([^]+): through this table$/, "*1: lewat tabel ini"],
  [/^([^]+), together with (\d+) more tables?$/, "*1, bersama $2 tabel lain"], [/^([^]+), later in the queue$/, "*1, nanti di antrean"], [/^([^]+)\. A package may add it$/, "*1. Mungkin ditambahkan sebuah package"],
  [/^([^]+ (?:accessor|migrations)), but of ([^]+?)(?: and (\d+) more)?$/, (m, first, names, n) => `${say(first)}, tapi ada di ${names}${n ? ` dan ${n} lainnya` : ""}`],
  // steps
  [/^Load (.+) with it$/, "Muat $1 sekaligus"], [/^Load (.+)$/, "Muat $1"], [/^Joined to (.+)$/, "Digabung ke $1"], [/^Only those with matching (.+)$/, "Hanya yang punya $1 yang cocok"], [/^Only those with(out)? (.+)$/, (m, no, what) => `Hanya yang ${no ? "tidak " : ""}punya ${what}`],
  [/^See whether there is no (.+)$/, "Lihat apakah $1 tidak ada"], [/^See whether there is an? (.+)$/, "Lihat apakah ada $1"], [/^See whether there is (.+)$/, "Lihat apakah ada $1"], [/^Count (?:the )?(.+)$/, "Hitung $1"], [/^Add up ?(.*)$/, "Jumlahkan $1"], [/^Average ?(.*)$/, "Rata-rata $1"], [/^Largest ?(.*)$/, "$1 terbesar"], [/^Smallest ?(.*)$/, "$1 terkecil"],
  [/^List (\S+) of (.+)$/, "Ambil daftar $1 dari $2"], [/^List (.+)$/, "Ambil daftar $1"], [/^Look up (.+)$/, "Cari di $1"],
  [/^Find an? (.+), or add it; change it when it exists$/, "Cari $1, tambahkan kalau belum ada, ubah kalau sudah ada"], [/^Find an? (.+), or add it$/, "Cari $1, atau tambahkan"], [/^Find (?:an?|the) (.+) from the address$/, "Cari $1 dari alamatnya"], [/^Find (?:an? |the )?(.+)$/, "Cari $1"],
  [/^Check that (.*) exists$/, "Cek bahwa $1 ada"], [/^Check that (.*) is not taken yet$/, "Cek bahwa $1 belum dipakai"], [/^Read the (.+) again$/, "Baca lagi $1"], [/^A scope of (.+) joins it$/, "Digabung oleh sebuah scope dari $1"],
  [/^Add (.+), or change those that exist$/, "Tambah $1, atau ubah yang sudah ada"], [/^Add (.+) that another query finds$/, "Tambah $1 dari hasil query lain"], [/^(Add|Replace|Remove|Switch) the (.+) of the (.+)$/, (m, verb, what, of) => `${{ Add: "Tambah", Replace: "Ganti", Remove: "Lepas", Switch: "Tukar" }[verb]} ${what} milik ${of}`],
  [/^Add to (.+)$/, "Tambah ke $1"], [/^Add (?:an? )?(.+)$/, "Tambah $1"], [/^Save whether the address of the (.+) is confirmed$/, "Simpan apakah alamat $1 sudah dikonfirmasi"], [/^Save the (.+)$/, "Simpan $1"],
  [/^(Raise|Lower) a number of (?:the )?(.+)$/, (m, up, of) => `${up === "Raise" ? "Naikkan" : "Turunkan"} sebuah angka di ${of}`], [/^Raise or lower numbers of (.+)$/, "Naikkan atau turunkan angka di $1"], [/^Raise (\S+) of (?:the )?(.+)$/, "Naikkan $1 di $2"], [/^Lower (\S+) of (?:the )?(.+)$/, "Turunkan $1 di $2"],
  [/^Change (?:the )?(.+)$/, "Ubah $1"], [/^Restore (?:the )?(.+)$/, "Pulihkan $1"], [/^Mark (?:the )?(.+) as deleted$/, "Tandai $1 sebagai terhapus"], [/^Delete from (.+)$/, "Hapus dari $1"], [/^Delete (?:the )?(.+)$/, "Hapus $1"],
  [/^The view (\S+) reads (.+)$/, "View $1 membaca $2"], [/^The (trigger|procedure|function) (\S+) uses (.+)$/, (m, kind, name, table) => `${KEPT[kind]} ${name} memakai ${table}`], [/^The (trigger|procedure|function) (\S+) runs here, and not all of its SQL can be read$/, (m, kind, name) => `${KEPT[kind]} ${name} berjalan di sini, dan tidak semua SQL-nya bisa dibaca`],
  [/^The procedure (\S+) runs in the database, and its code is not in the migrations$/, "Procedure $1 berjalan di database, dan kodenya tidak ada di migration"], [/^Run ([^]+) in the database$/, "Jalankan $1 di database"],
  [/^The database also deletes its (.+)$/, "Database ikut menghapus $1 miliknya"], [/^The database empties (\S+) of its (.+)$/, "Database mengosongkan $1 di $2 miliknya"],
  [/^Answer (\d+), without content$/, "Jawab $1, tanpa isi"], [/^Answer with ([^]+)$/, "Jawab dengan $1"], [/^Answer from (.+)$/, "Jawab dari $1"], [/^Answer ([^]+)$/, "Jawab $1"], [/^Stop with ([^]+)$/, "Berhenti dengan $1"], [/^Throw ([^]+)$/, "Lempar $1"],
  [/^from ([\w]+\(\))$/, "dari $1"], [/^with a page$/, "dengan halaman"], [/^with ([^]+)$/, "dengan $1"], [/^(\d+), without content$/, "$1, tanpa isi"], [/^from the page$/, "dari halaman"],
  [/^May the user ([^?]*)\?([^]*)$/, "Bolehkah user $1?$2"], [/^(\S+) reacts to ([^]+)$/, "$1 bereaksi pada $2"], [/^(\S+) reacts$/, "$1 bereaksi"], [/^(\S+) shapes the answer$/, "$1 membentuk jawabannya"], [/^the page (.+)$/, "halaman $1"], [/^(.+) is thrown$/, "$1 dilempar"],
  [/^for each of (?:the )?([^]+)$/, "untuk tiap $1"], [/^while ([^]+)$/, "selama $1"], [/^if ([^]+) is ('[^']*'|"[^"]*"|[\w:]+)$/, "jika $1 adalah $2"], [/^if ([^]+)$/, "jika $1"], [/^unless ([^]+)$/, "kecuali $1"], [/^([^]+) is not in the cache$/, "$1 belum ada di cache"],
  // what is not known
  [/^(.+) (?:is|are) chosen while running; at most ([^]+)$/, (m, what, most) => `${CHOSEN[what] ?? what} dipilih saat berjalan; paling banyak ${most}`],
  [/^Which of (\d+) pages is shown here is chosen while running$/, "Yang mana dari $1 halaman yang tampil di sini dipilih saat berjalan"],
  [/^A column of (.+) is chosen while running: ([^]+)$/, "Sebuah kolom $1 dipilih saat berjalan: $2"], [/^A column or relation of (.+) is chosen while running: ([^]+)$/, "Sebuah kolom atau relasi $1 dipilih saat berjalan: $2"], [/^The name of the method is chosen while running: ([^]+)$/, "Nama method-nya dipilih saat berjalan: $1"],
  [/^The class before ::(.+) is chosen while running$/, "Kelas sebelum ::$1 dipilih saat berjalan"], [/^The columns in ([^]+) are chosen while running$/, "Kolom di $1 dipilih saat berjalan"], [/^The method of (.+) is chosen while running$/, "Method $1 yang dipakai dipilih saat berjalan"], [/^The table in the rule for (.+) is chosen while running$/, "Tabel di aturan $1 dipilih saat berjalan"],
  [/^(More relations|The relations) are chosen while running, in ([^]+)$/, (m, more, where) => `${more === "More relations" ? "Relasi lainnya" : "Relasinya"} dipilih saat berjalan, di ${where}`], [/^More rules(?: of (.+))? are put together while running$/, (m, of) => `Aturan lainnya${of ? ` di ${of}` : ""} disusun saat berjalan`], [/^The rules of (.+) are put together while running$/, "Aturan di $1 disusun saat berjalan"],
  [/^(.+)\(\) on a table whose name is chosen while running$/, "$1() pada tabel yang namanya dipilih saat berjalan"], [/^What runs at (.+) of (.+) is only known while running$/, "Yang berjalan pada $1 milik $2 baru diketahui saat berjalan"],
  [/^(.+) (?:is|are) chosen while running$/, (m, what) => (CHOSEN[what] ? `${CHOSEN[what]} dipilih saat berjalan` : null)],
  [/^\$(\S+) is not a column of (\S+), a relation or an accessor$/, "$$$1 bukan kolom $2, bukan relasi, dan bukan accessor"], [/^(\S+) has no column ([^]*) according to the migrations$/, "$1 tidak punya kolom $2 menurut migration"],
  [/^(\S+) has no method (\S+), so this API can only answer with an error$/, "$1 tidak punya method $2, jadi API ini hanya bisa menjawab error"], [/^(\S+) has no method (\S+)\. Another class of the project has$/, "$1 tidak punya method $2. Kelas lain di proyek ini punya"],
  [/^([^]+) may load a relation, but it is not clear what ([^]+) is$/, "$1 mungkin memuat relasi, tapi tidak jelas $2 itu apa"], [/^([^]+) may change a table, but it is not clear what ([^]+) is$/, "$1 mungkin mengubah tabel, tapi tidak jelas $2 itu apa"], [/^([^]+) may use a table, but it is not clear what ([^]+) holds$/, "$1 mungkin memakai tabel, tapi tidak jelas isi $2"], [/^([^]+) may use a table, but it is not clear what ([^]+) is$/, "$1 mungkin memakai tabel, tapi tidak jelas $2 itu apa"],
  [/^(\S+) is code outside the project$/, "$1 adalah kode di luar proyek"], [/^(\S+) does not exist in the project$/, "$1 tidak ada di proyek"], [/^(\S+) leads to something that is not known$/, "$1 mengarah ke sesuatu yang tidak dikenal"], [/^(\S+) can be that of ([^]+?)(?: and (\d+) more)?$/, (m, what, names, n) => `${what} bisa milik ${names}${n ? ` dan ${n} lainnya` : ""}`],
  [/^What decides about (.+) is not in the project$/, "Yang menentukan $1 tidak ada di proyek"], [/^What decides here is not in the project$/, "Yang menentukan di sini tidak ada di proyek"],
  [/^A query on (.+) is handed to (.+), which may run it$/, "Query pada $1 diserahkan ke $2, yang mungkin menjalankannya"], [/^(.+) is handed to (.+), which may run its code$/, "$1 diserahkan ke $2, yang mungkin menjalankan kodenya"], [/^(.+) is handed to (.+), which is code of a package$/, "$1 diserahkan ke $2, yang merupakan kode package"],
  [/^(\S+) on a query of an unknown table is not known to this tool$/, "$1 pada query tabel yang tidak diketahui belum dikenal alat ini"], [/^(\S+) on a query of (.+) is not known to this tool$/, "$1 pada query $2 belum dikenal alat ini"], [/^(\S+) of (\S+) has no code in this project, and may use a table$/, "$1 milik $2 tidak punya kode di proyek ini, dan mungkin memakai tabel"],
  [/^(\S+) looks for a user, and there is no model User$/, "$1 mencari user, tapi model User tidak ada"], [/^([^]+) is not a relation that can be followed$/, "$1 bukan relasi yang bisa diikuti"], [/^(.+) is not a scope of (.+)$/, "$1 bukan scope dari $2"], [/^(.+) is not a relation of (.+)$/, "$1 bukan relasi dari $2"],
  [/^(\S+) belongs to a package, and (\S+) may use a table of it$/, "$1 milik sebuah package, dan $2 mungkin memakai tabelnya"],
  [/^([^]+) belongs to a relation that is not known$/, "$1 milik relasi yang tidak dikenal"], [/^([^]+) is a relation that is not known$/, "$1 adalah relasi yang tidak dikenal"], [/^The relation (.*) can lead to several tables$/, "Relasi $1 bisa mengarah ke beberapa tabel"], [/^([^]+) can lead to several tables$/, "$1 bisa mengarah ke beberapa tabel"], [/^Whether (.+) is loaded is not clear$/, "Tidak jelas apakah $1 sudah dimuat"],
  [/^(\S+) changes the database itself$/, "$1 mengubah struktur databasenya"], [/^The code of ([^]+) is not followed$/, "Kode $1 tidak diikuti"], [/^The command ([^]+) is run, and its code is not followed$/, "Command $1 dijalankan, dan kodenya tidak diikuti"],
  [/^The Livewire component (.+) was not found in the project$/, "Komponen Livewire $1 tidak ditemukan di proyek"], [/^The component (.+) was not found in the project$/, "Komponen $1 tidak ditemukan di proyek"], [/^The page (.+) was not found in the project$/, "Halaman $1 tidak ditemukan di proyek"], [/^The page (.+) could not be read: ([^]+)$/, "Halaman $1 tidak bisa dibaca: $2"],
  [/^(\S+) was not found in the project([^]*)$/, "$1 tidak ditemukan di proyek$2"], [/^(\S+) listens to events in a way that is not known, and may react$/, "$1 mendengarkan event dengan cara yang tidak dikenal, dan mungkin bereaksi"],
  [/^Calls go deeper than (\d+) here, and are not followed further$/, "Panggilannya lebih dalam dari $1 tingkat, dan tidak diikuti lagi"],
  [/^This API makes more than (\d+) calls\. After those, a method that was already followed counts as doing the same again, also when it is given something else$/, "API ini membuat lebih dari $1 panggilan. Setelah itu, method yang sudah diikuti dianggap melakukan hal yang sama lagi, juga kalau diberi sesuatu yang lain"],
  [/^This API could not be followed: ([^]+)$/, "API ini tidak bisa diikuti: $1"], [/^The handler is not written out: ([^]+)$/, "Handler-nya tidak ditulis langsung: $1"],
  // places that could not be read
  [/^A column of (.+) has a name that is not written out$/, "Sebuah kolom $1 namanya tidak ditulis langsung"], [/^(Schema::\S+) uses a table name that is not written out$/, "$1 memakai nama tabel yang tidak ditulis langsung"], [/^(Schema::\S+) changes (.+), which no migration creates$/, "$1 mengubah $2, yang tidak dibuat migration mana pun"],
  [/^(Route::\S+) is not known here, so routes that it may make are not listed$/, "$1 tidak dikenal di sini, jadi route yang mungkin dibuatnya tidak dicantumkan"], [/^The routes in (.+) could not be found or read$/, "Route di $1 tidak bisa ditemukan atau dibaca"], [/^Could not be read: ([^]+)$/, "Tidak bisa dibaca: $1"],
  [/^(\S+) loads (\S+) in a way that is not known here, so the addresses and controllers of its routes may be others$/, "$1 memuat $2 dengan cara yang tidak dikenal di sini, jadi alamat dan controller route-nya bisa berbeda"],
];

let language = "en";
/** "en" or "id". */
export function speak(name) { language = name === "id" ? "id" : "en"; }
export const spoken = () => language;
/** A sentence in the language that was chosen. */
export function say(sentence) {
  if (language === "en") return sentence;
  if (Object.hasOwn(EXACT, sentence)) return EXACT[sentence];
  for (const [form, to] of PATTERNS) {
    const found = form.exec(sentence);
    if (!found) continue;
    if (typeof to === "function") { const said = to(...found); if (said !== null) return said; continue; }
    return to.replace(/\$\$|([$*])(\d)/g, (all, mark, n) => (all === "$$" ? "$" : mark === "*" ? say(found[n]) : found[n] ?? "")).replace(/^(Cari|Ambil daftar|Tambah|Ubah|Hapus|Hitung|Pulihkan|Tandai) (?:\S+ dari )?rows?\b/, (all) => all.replace(/rows?$/, "baris")).trimEnd();
  }
  return sentence;
}
/** "3 tables" and "1 table". */
export const many = (n, one) => (language === "en" ? `${n} ${n === 1 ? one : `${one}s`}` : `${n} ${COUNTED[one] ?? one}`);
