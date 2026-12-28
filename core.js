/* ==========================================================================
   core.js — Logika bisnis StokGudang (dipakai bersama)
   - Di Google Apps Script: salin isi file ini sebagai file "core.gs"
   - Di aplikasi (mode demo): dimuat langsung oleh index.html
   Tidak memakai API khusus Apps Script / browser; penyimpanan lewat adapter `db`.
   ========================================================================== */
var CORE = (function () {
  'use strict';

  var LOKASI = ['GUDANG_UTAMA', 'BAR', 'GUDANG_BELAKANG'];
  var LOKASI_NAMA = { GUDANG_UTAMA: 'Gudang Utama', BAR: 'Bar', GUDANG_BELAKANG: 'Gudang Belakang', ALL: 'Semua Lokasi' };

  var JENIS = {
    MASUK:       { label: 'Penerimaan Barang',       dari: false, ke: true },
    TRANSFER:    { label: 'Transfer Antar Lokasi',   dari: true,  ke: true },
    PEMAKAIAN:   { label: 'Pemakaian / Pengeluaran', dari: true,  ke: false },
    WASTE:       { label: 'Rusak / Expired',         dari: true,  ke: false },
    RETUR:       { label: 'Retur ke Supplier',       dari: true,  ke: false },
    PENYESUAIAN: { label: 'Adjustment Stok',      dari: false, ke: true }
  };

  var SCHEMA = {
    Users:        ['username', 'nama', 'role', 'salt', 'hash', 'aktif', 'dibuat'],
    Barang:       ['kode', 'nama', 'merek', 'kategori', 'stasiun', 'satuan', 'tipe', 'min_stok', 'harga', 'supplier', 'aktif', 'diubah'],
    Transaksi:    ['id', 'no_trx', 'waktu', 'tanggal', 'jenis', 'kode', 'nama_barang', 'satuan', 'qty', 'dari', 'ke', 'harga',
                   'ref_nota', 'supplier', 'keterangan', 'user', 'status', 'void_oleh', 'void_alasan'],
    Opname:       ['id', 'batch', 'waktu', 'tanggal', 'lokasi', 'kode', 'nama_barang', 'satuan', 'stok_sistem', 'stok_fisik',
                   'selisih', 'keterangan', 'user', 'status', 'disetujui_oleh', 'waktu_setuju'],
    Rekonsiliasi: ['id', 'batch', 'waktu', 'periode', 'tanggal_cutoff', 'lokasi', 'sumber', 'kode', 'nama_barang',
                   'stok_app', 'stok_erp', 'selisih', 'status', 'keterangan', 'user'],
    // buku titipan customer: barang sudah terjual, jadi TIDAK memengaruhi stok. jenis: TITIP / AMBIL
    Titipan:      ['id', 'no_titip', 'no_ambil', 'jenis', 'waktu', 'tanggal', 'customer', 'telp', 'ref_nota', 'kode', 'nama_barang', 'satuan',
                   'qty', 'lokasi', 'keterangan', 'user', 'status', 'void_oleh', 'void_alasan'],
    Log:          ['waktu', 'user', 'aksi', 'detail']
  };
  var TEXT_COLS = ['id', 'no_trx', 'batch', 'kode', 'username', 'ref_nota', 'salt', 'hash', 'periode', 'no_titip', 'no_ambil', 'telp'];
  var STOK_HEADER = ['kode', 'nama', 'kategori', 'satuan'].concat(LOKASI)
    .concat(['total', 'min_stok', 'status', 'nilai', 'update_terakhir']);
  var KAT = ['masuk', 'transfer_masuk', 'transfer_keluar', 'pemakaian', 'waste', 'retur', 'penyesuaian'];

  var ALL = ['admin', 'supervisor', 'kepala_gudang'], SUP = ['admin', 'supervisor'], GDG = ['admin', 'kepala_gudang'];
  var PERM = {
    logout: ALL, changePassword: ALL, meta: ALL, dashboard: ALL, stok: ALL, listTransaksi: ALL, kartuStok: ALL,
    mutasi: ALL, listBarang: ALL, listOpname: ALL, listRekon: ALL,
    listTitipan: ALL, addTitipan: ALL, ambilTitipan: ALL, voidTitipan: SUP, importTitipan: SUP,
    addTransaksi: GDG, saveBarang: GDG, submitOpname: GDG,
    voidTransaksi: SUP, addAdjustment: SUP, approveOpname: SUP, saveRekon: SUP, listLog: SUP,
    listUsers: ['admin'], saveUser: ['admin']
  };
  var WRITE = ['login', 'logout', 'changePassword', 'addTransaksi', 'saveBarang', 'submitOpname', 'voidTransaksi',
    'approveOpname', 'saveRekon', 'saveUser', 'addTitipan', 'ambilTitipan', 'voidTitipan', 'importTitipan', 'addAdjustment'];

  /* ---------------- util ---------------- */
  function S(x) { return x === null || x === undefined ? '' : String(x).trim(); }
  function num(x) {
    if (typeof x === 'number') return isFinite(x) ? x : 0;
    var n = parseFloat(S(x).replace(/\s/g, '').replace(',', '.'));
    return isFinite(n) ? n : 0;
  }
  function r3(n) { return Math.round(n * 1000) / 1000; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function fmtDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function fmtDT(d) { return fmtDate(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }
  function today() { return fmtDate(new Date()); }
  function now() { return fmtDT(new Date()); }
  function stamp() { var d = new Date(); return fmtDate(d).replace(/-/g, '') + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '-' + Math.floor(Math.random() * 900 + 100); }
  function need(c, msg) { if (!c) throw new Error(msg); }
  function byTime(a, b) { var x = S(a.tanggal) + S(a.waktu), y = S(b.tanggal) + S(b.waktu); return x < y ? -1 : x > y ? 1 : 0; }

  function sha256(s) {
    var ascii = unescape(encodeURIComponent(s));
    function rr(v, a) { return (v >>> a) | (v << (32 - a)); }
    var mp = Math.pow, mw = mp(2, 32), i, j, result = '', words = [], bitLen = ascii.length * 8;
    var hash = [], k = [], pc = 0, comp = {};
    for (var c = 2; pc < 64; c++) {
      if (!comp[c]) {
        for (i = 0; i < 313; i += c) comp[i] = c;
        hash[pc] = (mp(c, .5) * mw) | 0; k[pc++] = (mp(c, 1 / 3) * mw) | 0;
      }
    }
    ascii += '\x80';
    while (ascii.length % 64 - 56) ascii += '\x00';
    for (i = 0; i < ascii.length; i++) { j = ascii.charCodeAt(i); words[i >> 2] |= j << ((3 - i) % 4) * 8; }
    words[words.length] = ((bitLen / mw) | 0); words[words.length] = bitLen;
    for (j = 0; j < words.length;) {
      var w = words.slice(j, j += 16), old = hash; hash = hash.slice(0, 8);
      for (i = 0; i < 64; i++) {
        var w15 = w[i - 15], w2 = w[i - 2], a = hash[0], e = hash[4];
        var t1 = hash[7] + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & hash[5]) ^ ((~e) & hash[6])) + k[i] +
          (w[i] = (i < 16) ? w[i] : (w[i - 16] + (rr(w15, 7) ^ rr(w15, 18) ^ (w15 >>> 3)) + w[i - 7] + (rr(w2, 17) ^ rr(w2, 19) ^ (w2 >>> 10))) | 0);
        var t2 = (rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
        hash = [(t1 + t2) | 0].concat(hash); hash[4] = (hash[4] + t1) | 0;
      }
      for (i = 0; i < 8; i++) hash[i] = (hash[i] + old[i]) | 0;
    }
    for (i = 0; i < 8; i++) for (j = 3; j + 1; j--) { var b = (hash[i] >> (j * 8)) & 255; result += (b < 16 ? '0' : '') + b.toString(16); }
    return result;
  }

  /* ---------------- data helpers ---------------- */
  function rows(db, name) { return db.read(name); }
  function log(db, u, aksi, detail) { db.append('Log', [{ waktu: now(), user: u, aksi: aksi, detail: detail }]); }
  function barangList(db) { return rows(db, 'Barang').map(function (b) { b.kode = S(b.kode); return b; }).filter(function (b) { return b.kode; }); }
  function barangMap(db) { var m = {}; barangList(db).forEach(function (b) { m[b.kode] = b; }); return m; }
  // tipe: STOK (dilacak), MENU (racikan bar, belum dilacak), JASA (non-barang)
  function isStok(b) { return (S(b.tipe) || 'STOK') === 'STOK'; }
  function stokBarang(db) { return barangList(db).filter(isStok); }
  function activeTx(db) { return rows(db, 'Transaksi').filter(function (t) { return S(t.status) !== 'VOID'; }); }
  function checkLok(l, label) { need(LOKASI.indexOf(l) >= 0, label + ' tidak valid'); }

  // efek tiap baris transaksi ke stok: [lokasi, qty bertanda, kategori]
  function effects(t) {
    var q = num(t.qty);
    switch (S(t.jenis)) {
      case 'MASUK': return [[t.ke, q, 'masuk']];
      case 'TRANSFER': return [[t.dari, -q, 'transfer_keluar'], [t.ke, q, 'transfer_masuk']];
      case 'PEMAKAIAN': return [[t.dari, -q, 'pemakaian']];
      case 'WASTE': return [[t.dari, -q, 'waste']];
      case 'RETUR': return [[t.dari, -q, 'retur']];
      case 'PENYESUAIAN': return [[t.ke, q, 'penyesuaian']];
    }
    return [];
  }
  function stokMap(tx, upto) {
    var m = {};
    tx.forEach(function (t) {
      if (upto && S(t.tanggal) > upto) return;
      var k = S(t.kode);
      effects(t).forEach(function (e) { m[k] = m[k] || {}; m[k][e[0]] = (m[k][e[0]] || 0) + e[1]; });
    });
    return m;
  }
  function stokRows(db, tx) {
    var m = stokMap(tx || activeTx(db));
    return stokBarang(db).map(function (b) {
      var o = { kode: b.kode, nama: b.nama, kategori: b.kategori, satuan: b.satuan, harga: num(b.harga), min_stok: num(b.min_stok), aktif: S(b.aktif) || 'YA' };
      var tot = 0;
      LOKASI.forEach(function (l) { o[l] = r3((m[b.kode] || {})[l] || 0); tot += o[l]; });
      o.total = r3(tot);
      o.nilai = Math.round(tot * o.harga);
      o.status = tot <= 0 ? 'Habis' : (tot <= o.min_stok ? 'Menipis' : 'Aman');
      return o;
    });
  }
  function refreshStokSheet(db) {
    if (!db.replaceAll) return;
    var t = now();
    db.replaceAll('Stok_Realtime', STOK_HEADER, stokRows(db).map(function (o) { o.update_terakhir = t; return o; }));
  }

  /* ---------------- auth ---------------- */
  function ensureAdmin(db) {
    if (rows(db, 'Users').length) return;
    var salt = db.uuid();
    db.append('Users', [{ username: 'admin', nama: 'Administrator', role: 'admin', salt: salt, hash: sha256(salt + 'admin123'), aktif: 'YA', dibuat: now() }]);
  }
  function aLogin(db, q) {
    ensureAdmin(db);
    var un = S(q.username).toLowerCase();
    var u = rows(db, 'Users').filter(function (x) { return S(x.username).toLowerCase() === un; })[0];
    if (!u || S(u.aktif) === 'TIDAK' || sha256(S(u.salt) + S(q.password)) !== S(u.hash)) throw new Error('Username atau password salah');
    var tok = db.uuid() + db.uuid();
    var pub = { username: S(u.username), nama: S(u.nama), role: S(u.role) };
    db.putSession(tok, pub);
    log(db, pub.username, 'LOGIN', '');
    return { token: tok, user: pub };
  }
  function aChangePassword(db, q, u) {
    var x = rows(db, 'Users').filter(function (r) { return S(r.username) === u.username; })[0];
    need(x && sha256(S(x.salt) + S(q.lama)) === S(x.hash), 'Password lama salah');
    need(S(q.baru).length >= 6, 'Password baru minimal 6 karakter');
    var salt = db.uuid();
    db.update('Users', function (r) { return S(r.username) === u.username; }, { salt: salt, hash: sha256(salt + S(q.baru)) });
    log(db, u.username, 'GANTI_PASSWORD', '');
    return { ok: true };
  }
  function aListUsers(db) {
    return rows(db, 'Users').map(function (u) { return { username: S(u.username), nama: u.nama, role: u.role, aktif: S(u.aktif) || 'YA', dibuat: u.dibuat }; });
  }
  function aSaveUser(db, q, u) {
    var un = S(q.username).toLowerCase();
    need(/^[a-z0-9._-]{3,30}$/.test(un), 'Username 3-30 karakter (huruf kecil, angka, . _ -)');
    need(ALL.indexOf(q.role) >= 0, 'Role tidak valid');
    var ada = rows(db, 'Users').some(function (r) { return S(r.username).toLowerCase() === un; });
    var patch = { nama: S(q.nama), role: q.role, aktif: q.aktif === 'TIDAK' ? 'TIDAK' : 'YA' };
    if (S(q.password)) { need(S(q.password).length >= 6, 'Password minimal 6 karakter'); patch.salt = db.uuid(); patch.hash = sha256(patch.salt + S(q.password)); }
    if (ada) {
      need(!(un === u.username && (patch.aktif === 'TIDAK' || patch.role !== 'admin')), 'Tidak bisa menonaktifkan / menurunkan role akun sendiri');
      db.update('Users', function (r) { return S(r.username).toLowerCase() === un; }, patch);
    } else {
      need(patch.hash, 'Password wajib diisi untuk user baru');
      patch.username = un; patch.dibuat = now();
      db.append('Users', [patch]);
    }
    log(db, u.username, ada ? 'UBAH_USER' : 'TAMBAH_USER', un + ' (' + q.role + ')');
    return { ok: true };
  }

  /* ---------------- master barang ---------------- */
  function aSaveBarang(db, q, u) {
    var list = q.items || [q], map = barangMap(db), baru = [], upd = {}, ubah = 0;
    list.forEach(function (it) {
      var kode = S(it.kode).toUpperCase();
      need(kode && S(it.nama), 'Kode dan nama barang wajib diisi');
      var tipe = S(it.tipe).toUpperCase() || 'STOK';
      need(['STOK', 'MENU', 'JASA'].indexOf(tipe) >= 0, 'Tipe barang harus STOK / MENU / JASA');
      var o = { kode: kode, nama: S(it.nama), merek: S(it.merek), kategori: S(it.kategori), stasiun: S(it.stasiun), tipe: tipe,
        satuan: S(it.satuan) || 'PCS', min_stok: num(it.min_stok),
        harga: num(it.harga), supplier: S(it.supplier), aktif: S(it.aktif) === 'TIDAK' ? 'TIDAK' : 'YA', diubah: now() };
      if (map[kode] && !map[kode]._baru) { upd[kode] = o; }
      else { o._baru = 1; if (map[kode]) baru[baru.indexOf(map[kode])] = o; else baru.push(o); map[kode] = o; }
    });
    ubah = Object.keys(upd).length;
    if (ubah) db.update('Barang', function (r) { return upd.hasOwnProperty(S(r.kode)); }, function (r) { return upd[S(r.kode)]; });
    baru.forEach(function (o) { delete o._baru; });
    if (baru.length) db.append('Barang', baru);
    log(db, u.username, 'SIMPAN_BARANG', baru.length + ' baru, ' + ubah + ' diubah');
    refreshStokSheet(db);
    return { baru: baru.length, diubah: ubah };
  }

  /* ---------------- transaksi ---------------- */
  function aAddTransaksi(db, q, u) {
    var j = JENIS[q.jenis];
    need(j && q.jenis !== 'PENYESUAIAN', 'Jenis transaksi tidak valid');
    var dari = j.dari ? S(q.dari) : '', ke = j.ke ? S(q.ke) : '';
    if (j.dari) checkLok(dari, 'Lokasi asal');
    if (j.ke) checkLok(ke, 'Lokasi tujuan');
    need(!(dari && ke && dari === ke), 'Lokasi asal dan tujuan tidak boleh sama');
    var tgl = S(q.tanggal) || today();
    need(/^\d{4}-\d{2}-\d{2}$/.test(tgl), 'Format tanggal salah');
    need(tgl <= today(), 'Tanggal tidak boleh di masa depan');
    var items = (q.items || []).filter(function (i) { return S(i.kode); });
    need(items.length, 'Minimal 1 barang');
    var map = barangMap(db), butuh = {};
    items.forEach(function (i) {
      need(map[S(i.kode)], 'Barang ' + i.kode + ' tidak ada di master');
      need(isStok(map[S(i.kode)]), map[S(i.kode)].nama + ' bertipe ' + map[S(i.kode)].tipe + ' (tidak dilacak stoknya)');
      need(num(i.qty) > 0, 'Qty ' + map[S(i.kode)].nama + ' harus lebih dari 0');
      butuh[S(i.kode)] = (butuh[S(i.kode)] || 0) + num(i.qty);
    });
    if (dari) {
      var m = stokMap(activeTx(db));
      Object.keys(butuh).forEach(function (k) {
        var ada = r3((m[k] || {})[dari] || 0);
        need(ada >= butuh[k] - 1e-9, 'Stok ' + map[k].nama + ' di ' + LOKASI_NAMA[dari] + ' tidak cukup (tersedia ' + ada + ' ' + map[k].satuan + ')');
      });
    }
    var no = (q.jenis === 'MASUK' ? 'IN' : q.jenis === 'TRANSFER' ? 'TRF' : q.jenis === 'PEMAKAIAN' ? 'OUT' : q.jenis.substr(0, 3)) + '-' + stamp();
    var w = now();
    var out = items.map(function (i, n) {
      var b = map[S(i.kode)];
      return { id: no + '-' + (n + 1), no_trx: no, waktu: w, tanggal: tgl, jenis: q.jenis, kode: b.kode, nama_barang: b.nama,
        satuan: b.satuan, qty: r3(num(i.qty)), dari: dari, ke: ke, harga: num(i.harga) || num(b.harga), ref_nota: S(q.ref_nota),
        supplier: S(q.supplier), keterangan: S(i.ket) || S(q.keterangan), user: u.username, status: 'POSTED', void_oleh: '', void_alasan: '' };
    });
    db.append('Transaksi', out);
    log(db, u.username, 'TRANSAKSI_' + q.jenis, no + ' (' + out.length + ' item)');
    refreshStokSheet(db);
    return { no_trx: no, baris: out.length };
  }
  // Adjustment akhir bulan: stok sistem per tanggal disamakan dengan stok fisik (di luar titipan)
  function aAddAdjustment(db, q, u) {
    var lok = S(q.lokasi), tgl = S(q.tanggal), ket = S(q.keterangan); checkLok(lok, 'Lokasi');
    need(/^\d{4}-\d{2}-\d{2}$/.test(tgl) && tgl <= today(), 'Tanggal adjustment tidak valid');
    need(ket, 'Keterangan adjustment wajib diisi');
    var map = barangMap(db), m = stokMap(activeTx(db), tgl), no = 'ADJ-' + stamp(), w = now(), out = [], ada = {};
    (q.items || []).forEach(function (i) {
      var b = map[S(i.kode)]; need(b && isStok(b), 'Barang ' + i.kode + ' tidak ada');
      need(!ada[b.kode], b.nama + ' diisi dua kali'); ada[b.kode] = 1;
      var sis = r3((m[b.kode] || {})[lok] || 0), f = r3(num(i.fisik));
      need(Math.abs(sis - num(i.sistem)) < 1e-9, 'Stok ' + b.nama + ' sudah berubah. Muat ulang halaman lalu cek lagi');
      need(S(i.fisik) !== '' && f >= 0, 'Stok fisik ' + b.nama + ' tidak valid');
      var qty = r3(f - sis); if (qty === 0) return;
      out.push({ id: no + '-' + (out.length + 1), no_trx: no, waktu: w, tanggal: tgl, jenis: 'PENYESUAIAN', kode: b.kode, nama_barang: b.nama, satuan: b.satuan,
        qty: qty, dari: '', ke: lok, harga: '', ref_nota: '', supplier: '', keterangan: ket, user: u.username, status: 'POSTED', void_oleh: '', void_alasan: '' });
    });
    need(out.length, 'Tidak ada selisih yang perlu di-adjust');
    db.append('Transaksi', out);
    log(db, u.username, 'ADJUSTMENT_STOK', no + ' ' + lok + ' per ' + tgl + ' (' + out.length + ' item)');
    refreshStokSheet(db);
    return { no_trx: no, baris: out.length };
  }
  function aVoidTransaksi(db, q, u) {
    need(S(q.alasan), 'Alasan pembatalan wajib diisi');
    var n = db.update('Transaksi', function (r) { return S(r.no_trx) === S(q.no_trx) && S(r.status) !== 'VOID'; },
      { status: 'VOID', void_oleh: u.username, void_alasan: S(q.alasan) });
    need(n, 'Transaksi tidak ditemukan / sudah dibatalkan');
    log(db, u.username, 'VOID_TRANSAKSI', q.no_trx + ': ' + q.alasan);
    refreshStokSheet(db);
    return { dibatalkan: n };
  }
  function aListTransaksi(db, q) {
    var from = S(q.from) || '0000', to = S(q.to) || '9999', s = S(q.cari).toLowerCase();
    return rows(db, 'Transaksi').filter(function (t) {
      if (S(t.tanggal) < from || S(t.tanggal) > to) return false;
      if (q.jenis && q.jenis !== 'ALL' && t.jenis !== q.jenis) return false;
      if (q.lokasi && q.lokasi !== 'ALL' && t.dari !== q.lokasi && t.ke !== q.lokasi) return false;
      if (s && (S(t.nama_barang) + ' ' + S(t.kode) + ' ' + S(t.no_trx) + ' ' + S(t.ref_nota) + ' ' + S(t.supplier)).toLowerCase().indexOf(s) < 0) return false;
      return true;
    }).sort(byTime).reverse().map(clean);
  }
  function clean(o) { var c = {}; Object.keys(o).forEach(function (k) { if (k !== '_row') c[k] = o[k]; }); return c; }

  /* ---------------- titipan customer ---------------- */
  // nota titipan hangus 7 bulan setelah tanggal titip (aturan file Excel Titipan MC)
  var TITIP_BULAN = 7;
  function titipExp(tgl) {
    var p = S(tgl).split('-'), y = +p[0], m = +p[1] - 1 + TITIP_BULAN, d = +p[2];
    return fmtDate(new Date(y, m, Math.min(d, new Date(y, m + 1, 0).getDate())));
  }
  function normNota(x) { var s = S(x).replace(/'/g, '').toUpperCase(); return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : s; }
  function titipGroups(db) {
    var g = {}, list = [];
    var all = rows(db, 'Titipan').map(clean);
    all.forEach(function (r) {
      if (S(r.jenis) !== 'TITIP') return;
      var k = S(r.no_titip), o = g[k];
      if (!o) {
        o = g[k] = { no_titip: k, waktu: S(r.waktu), tanggal: S(r.tanggal), customer: S(r.customer), telp: S(r.telp), ref_nota: S(r.ref_nota),
          lokasi: S(r.lokasi), keterangan: S(r.keterangan), user: S(r.user), batal: S(r.status) === 'VOID', void_oleh: S(r.void_oleh), void_alasan: S(r.void_alasan), items: [], ambil: [] };
        list.push(o);
      }
      o.items.push({ kode: S(r.kode), nama_barang: S(r.nama_barang), satuan: S(r.satuan), qty: num(r.qty), diambil: 0, sisa: num(r.qty) });
    });
    all.forEach(function (r) {
      var o = g[S(r.no_titip)];
      if (S(r.jenis) !== 'AMBIL' || !o) return;
      o.ambil.push({ no_ambil: S(r.no_ambil), waktu: S(r.waktu), tanggal: S(r.tanggal), kode: S(r.kode), nama_barang: S(r.nama_barang), satuan: S(r.satuan), qty: num(r.qty),
        keterangan: S(r.keterangan), user: S(r.user), status: S(r.status), void_alasan: S(r.void_alasan) });
      if (S(r.status) === 'VOID') return;
      o.items.forEach(function (i) { if (i.kode === S(r.kode)) { i.diambil = r3(i.diambil + num(r.qty)); i.sisa = r3(i.qty - i.diambil); } });
    });
    list.forEach(function (o) {
      var sisa = o.items.some(function (i) { return i.sisa > 0; }), ada = o.items.some(function (i) { return i.diambil > 0; });
      o.expired = titipExp(o.tanggal);
      o.status = o.batal ? 'BATAL' : !sisa ? 'SELESAI' : o.expired <= today() ? 'EXPIRED' : ada ? 'SEBAGIAN' : 'DITITIP';
    });
    return list.reverse();
  }
  function titipAktif(o) { return o.status === 'DITITIP' || o.status === 'SEBAGIAN'; }
  function aAddTitipan(db, q, u) {
    var cust = S(q.customer), nota = normNota(q.ref_nota), lok = S(q.lokasi), tgl = S(q.tanggal) || today();
    need(nota, 'No. nota penjualan wajib diisi');
    checkLok(lok, 'Lokasi simpan');
    need(/^\d{4}-\d{2}-\d{2}$/.test(tgl), 'Format tanggal salah');
    need(tgl <= today(), 'Tanggal tidak boleh di masa depan');
    var map = barangMap(db), jml = {}, urut = [];
    (q.items || []).forEach(function (i) {
      var k = S(i.kode); if (!k) return;
      need(map[k], 'Barang ' + k + ' tidak ada di master');
      need(num(i.qty) > 0, 'Qty ' + map[k].nama + ' harus lebih dari 0');
      if (!jml.hasOwnProperty(k)) { jml[k] = 0; urut.push(k); }
      jml[k] += num(i.qty);
    });
    need(urut.length, 'Minimal 1 barang');
    need(!titipGroups(db).some(function (o) { return !o.batal && normNota(o.ref_nota) === nota; }),
      'Nota ' + nota + ' sudah pernah diinput. No. nota yang sama tidak boleh dipakai 2 kali');
    var no = 'TTP-' + stamp(), w = now();
    db.append('Titipan', urut.map(function (k, n) {
      return { id: no + '-' + (n + 1), no_titip: no, no_ambil: '', jenis: 'TITIP', waktu: w, tanggal: tgl, customer: cust, telp: S(q.telp), ref_nota: nota,
        kode: k, nama_barang: map[k].nama, satuan: map[k].satuan, qty: r3(jml[k]), lokasi: lok, keterangan: S(q.keterangan), user: u.username, status: 'POSTED', void_oleh: '', void_alasan: '' };
    }));
    log(db, u.username, 'TITIPAN_MASUK', no + ' nota ' + nota + ' (' + urut.length + ' item)');
    return { no_titip: no };
  }
  function aAmbilTitipan(db, q, u) {
    var o = titipGroups(db).filter(function (x) { return x.no_titip === S(q.no_titip); })[0];
    need(o, 'Titipan tidak ditemukan');
    need(titipAktif(o), 'Titipan ini sudah ' + (o.batal ? 'dibatalkan' : o.status === 'EXPIRED' ? 'expired sejak ' + o.expired : 'habis diambil'));
    var tgl = S(q.tanggal) || today();
    need(/^\d{4}-\d{2}-\d{2}$/.test(tgl) && tgl >= o.tanggal && tgl <= today(), 'Tanggal ambil harus di antara tanggal titip dan hari ini');
    need(q.nota_ok === true, 'Nota dari customer harus dicek dulu');
    var jml = {};
    (q.items || []).forEach(function (i) { if (S(i.qty) !== '' && num(i.qty) !== 0) { need(num(i.qty) > 0, 'Qty tidak boleh negatif'); jml[S(i.kode)] = (jml[S(i.kode)] || 0) + num(i.qty); } });
    var ks = Object.keys(jml); need(ks.length, 'Isi qty yang diambil');
    var no = 'AMB-' + stamp(), w = now();
    var out = ks.map(function (k, n) {
      var b = o.items.filter(function (i) { return i.kode === k; })[0];
      need(b, 'Barang ' + k + ' tidak ada di titipan ini');
      need(jml[k] <= b.sisa + 1e-9, 'Sisa titipan ' + b.nama_barang + ' hanya ' + b.sisa + ' ' + b.satuan);
      return { id: no + '-' + (n + 1), no_titip: o.no_titip, no_ambil: no, jenis: 'AMBIL', waktu: w, tanggal: tgl, customer: o.customer, telp: o.telp, ref_nota: o.ref_nota,
        kode: k, nama_barang: b.nama_barang, satuan: b.satuan, qty: r3(jml[k]), lokasi: o.lokasi, keterangan: S(q.keterangan), user: u.username, status: 'POSTED', void_oleh: '', void_alasan: '' };
    });
    db.append('Titipan', out);
    log(db, u.username, 'TITIPAN_DIAMBIL', no + ' nota ' + o.ref_nota + ' (' + out.length + ' item)');
    return { no_ambil: no };
  }
  // Import buku titipan Excel. rows: {tanggal, ref_nota, nama, qty, tgl_ambil}. Nota+tanggal yang sudah ada dilewati, jadi aman diulang
  function aImportTitipan(db, q, u) {
    var lok = S(q.lokasi); checkLok(lok, 'Lokasi simpan');
    var nama = {}, ada = {}, g = {}, urut = [], out = [], w = now(), lewat = 0;
    barangList(db).forEach(function (b) { nama[S(b.nama).toLowerCase()] = b; });
    titipGroups(db).forEach(function (o) { if (!o.batal) ada[normNota(o.ref_nota) + '|' + o.tanggal] = 1; });
    var ok = function (t) { return /^\d{4}-\d{2}-\d{2}$/.test(t); };
    (q.rows || []).forEach(function (r, i) {
      var b = nama[S(r.nama).toLowerCase()], nota = normNota(r.ref_nota), t = S(r.tanggal), a = S(r.tgl_ambil), ke = 'Baris ' + (i + 1) + ': ';
      need(nota, ke + 'no. nota kosong'); need(ok(t), ke + 'tanggal titip salah'); need(b, ke + 'barang "' + S(r.nama) + '" tidak ada di master');
      need(num(r.qty) > 0, ke + 'qty salah'); need(!a || (ok(a) && a >= t), ke + 'tanggal ambil salah');
      var k = nota + '|' + t;
      if (!g[k]) { g[k] = { nota: nota, tgl: t, brg: {}, ks: [], amb: {} }; urut.push(k); }
      var o = g[k]; if (!o.brg[b.kode]) { o.brg[b.kode] = { b: b, qty: 0 }; o.ks.push(b.kode); }
      o.brg[b.kode].qty += num(r.qty);
      if (a) { o.amb[a] = o.amb[a] || {}; o.amb[a][b.kode] = (o.amb[a][b.kode] || 0) + num(r.qty); }
    });
    var n = 0;
    urut.forEach(function (k) {
      if (ada[k]) { lewat++; return; }
      var o = g[k], no = 'TTP-' + o.tgl.replace(/-/g, '') + '-' + o.nota; n++;
      var mk = function (id, amb, jenis, t, kode, qty) {
        var b = o.brg[kode].b;
        return { id: id, no_titip: no, no_ambil: amb, jenis: jenis, waktu: t, tanggal: t, customer: '', telp: '', ref_nota: o.nota, kode: kode, nama_barang: b.nama, satuan: b.satuan,
          qty: r3(qty), lokasi: lok, keterangan: 'Import Excel ' + w.slice(0, 10), user: u.username, status: 'POSTED', void_oleh: '', void_alasan: '' };
      };
      o.ks.forEach(function (c, i) { out.push(mk(no + '-' + (i + 1), '', 'TITIP', o.tgl, c, o.brg[c].qty)); });
      Object.keys(o.amb).forEach(function (t) {
        var a = 'AMB-' + t.replace(/-/g, '') + '-' + o.nota;
        Object.keys(o.amb[t]).forEach(function (c, i) { out.push(mk(a + '-' + (i + 1), a, 'AMBIL', t, c, o.amb[t][c])); });
      });
    });
    if (out.length) db.append('Titipan', out);
    log(db, u.username, 'IMPORT_TITIPAN', n + ' nota baru, ' + lewat + ' dilewati');
    return { baru: n, lewat: lewat };
  }
  // no_ambil diisi = batalkan satu pengambilan; kosong = batalkan titipannya
  function aVoidTitipan(db, q, u) {
    need(S(q.alasan), 'Alasan pembatalan wajib diisi');
    var o = titipGroups(db).filter(function (x) { return x.no_titip === S(q.no_titip); })[0], amb = S(q.no_ambil);
    need(o && !o.batal, 'Titipan tidak ditemukan / sudah dibatalkan');
    need(amb || !o.items.some(function (i) { return i.diambil > 0; }), 'Sudah ada yang diambil. Batalkan dulu pengambilannya');
    var n = db.update('Titipan', function (r) {
      return S(r.no_titip) === o.no_titip && S(r.status) !== 'VOID' && (amb ? S(r.no_ambil) === amb : S(r.jenis) === 'TITIP');
    }, { status: 'VOID', void_oleh: u.username, void_alasan: S(q.alasan) });
    need(n, 'Data tidak ditemukan / sudah dibatalkan');
    log(db, u.username, 'VOID_TITIPAN', (amb || o.no_titip) + ': ' + q.alasan);
    return { dibatalkan: n };
  }

  /* ---------------- laporan ---------------- */
  function aKartuStok(db, q) {
    var kode = S(q.kode), lok = q.lokasi || 'ALL', from = S(q.from) || '0000', to = S(q.to) || '9999';
    var b = barangMap(db)[kode]; need(b, 'Pilih barang');
    var saldo = 0, out = [];
    activeTx(db).filter(function (t) { return S(t.kode) === kode; }).sort(byTime).forEach(function (t) {
      if (lok === 'ALL' && t.jenis === 'TRANSFER') return;
      var eff = effects(t).filter(function (e) { return lok === 'ALL' || e[0] === lok; });
      if (!eff.length) return;
      var d = eff.reduce(function (a, e) { return a + e[1]; }, 0);
      if (S(t.tanggal) < from) { saldo += d; return; }
      if (S(t.tanggal) > to) return;
      if (!out.length) out.push({ tanggal: from === '0000' ? '' : from, waktu: '', no_trx: '', jenis: 'SALDO AWAL', keterangan: '', masuk: '', keluar: '', saldo: r3(saldo), user: '' });
      saldo += d;
      out.push({ tanggal: t.tanggal, waktu: t.waktu, no_trx: t.no_trx, jenis: t.jenis,
        keterangan: [t.dari ? LOKASI_NAMA[t.dari] : '', t.ke ? '→ ' + LOKASI_NAMA[t.ke] : '', t.supplier, t.ref_nota, t.keterangan].filter(S).join(' · '),
        masuk: d > 0 ? r3(d) : '', keluar: d < 0 ? r3(-d) : '', saldo: r3(saldo), user: t.user });
    });
    if (!out.length) out.push({ tanggal: from === '0000' ? '' : from, waktu: '', no_trx: '', jenis: 'SALDO AWAL', keterangan: 'Tidak ada mutasi', masuk: '', keluar: '', saldo: r3(saldo), user: '' });
    return { barang: { kode: b.kode, nama: b.nama, satuan: b.satuan }, saldo_akhir: r3(saldo), rows: out };
  }
  function aMutasi(db, q) {
    var lok = q.lokasi || 'ALL', from = S(q.from) || '0000', to = S(q.to) || '9999', res = {};
    stokBarang(db).forEach(function (b) {
      var o = { kode: b.kode, nama: b.nama, kategori: b.kategori, satuan: b.satuan, harga: num(b.harga), awal: 0 };
      KAT.forEach(function (k) { o[k] = 0; }); res[b.kode] = o;
    });
    activeTx(db).forEach(function (t) {
      var o = res[S(t.kode)]; if (!o) return;
      effects(t).forEach(function (e) {
        if (lok !== 'ALL' && e[0] !== lok) return;
        if (S(t.tanggal) < from) o.awal += e[1];
        else if (S(t.tanggal) <= to) o[e[2]] += e[1];
      });
    });
    return Object.keys(res).map(function (k) {
      var o = res[k], akhir = o.awal;
      KAT.forEach(function (c) { akhir += o[c]; });
      ['transfer_keluar', 'pemakaian', 'waste', 'retur'].forEach(function (c) { o[c] = -o[c]; });
      KAT.forEach(function (c) { o[c] = r3(o[c]); });
      o.awal = r3(o.awal); o.akhir = r3(akhir); o.nilai_akhir = Math.round(akhir * o.harga);
      return o;
    });
  }
  function aDashboard(db) {
    var tx = activeTx(db), st = stokRows(db, tx), t0 = today(), hm = {};
    barangList(db).forEach(function (b) { hm[b.kode] = num(b.harga); });
    var perJenis = {}, seen = {};
    tx.forEach(function (t) { if (S(t.tanggal) === t0 && !seen[t.no_trx]) { seen[t.no_trx] = 1; perJenis[t.jenis] = (perJenis[t.jenis] || 0) + 1; } });
    var lokasi = LOKASI.map(function (l) {
      var o = { lokasi: l, nama: LOKASI_NAMA[l], sku: 0, nilai: 0 };
      st.forEach(function (s) { if (s[l] > 0) { o.sku++; o.nilai += s[l] * s.harga; } });
      o.nilai = Math.round(o.nilai); return o;
    });
    var nilaiKeluarHariIni = 0;
    tx.forEach(function (t) { if (S(t.tanggal) === t0 && (t.jenis === 'PEMAKAIAN' || t.jenis === 'WASTE')) nilaiKeluarHariIni += num(t.qty) * (hm[S(t.kode)] || 0); });
    var opn = {}, titip = 0;
    try { titip = titipGroups(db).filter(titipAktif).length; } catch (e) { titip = 0; } // sheet Titipan belum dibuat
    rows(db, 'Opname').forEach(function (r) { if (S(r.status) === 'MENUNGGU') opn[r.batch] = 1; });
    return {
      total_sku: st.filter(function (s) { return s.aktif !== 'TIDAK'; }).length,
      menipis: st.filter(function (s) { return s.aktif !== 'TIDAK' && s.status !== 'Aman' && s.min_stok > 0; }),
      nilai_total: lokasi.reduce(function (a, l) { return a + l.nilai; }, 0),
      transaksi_hari_ini: Object.keys(seen).length, per_jenis: perJenis, lokasi: lokasi,
      nilai_keluar_hari_ini: Math.round(nilaiKeluarHariIni),
      opname_menunggu: Object.keys(opn).length, titipan_aktif: titip,
      terbaru: rows(db, 'Transaksi').sort(byTime).reverse().slice(0, 12).map(clean)
    };
  }

  /* ---------------- stock opname ---------------- */
  function aSubmitOpname(db, q, u) {
    var lok = S(q.lokasi); checkLok(lok, 'Lokasi');
    var map = barangMap(db), m = stokMap(activeTx(db)), batch = 'OPN-' + stamp(), w = now();
    var items = (q.items || []).filter(function (i) { return S(i.fisik) !== ''; });
    need(items.length, 'Isi minimal 1 stok fisik');
    var out = items.map(function (i, n) {
      var b = map[S(i.kode)]; need(b, 'Barang ' + i.kode + ' tidak ada');
      var sys = r3((m[b.kode] || {})[lok] || 0), f = r3(num(i.fisik));
      need(f >= 0, 'Stok fisik tidak boleh negatif');
      return { id: batch + '-' + (n + 1), batch: batch, waktu: w, tanggal: S(q.tanggal) || today(), lokasi: lok, kode: b.kode,
        nama_barang: b.nama, satuan: b.satuan, stok_sistem: sys, stok_fisik: f, selisih: r3(f - sys), keterangan: S(i.ket),
        user: u.username, status: 'MENUNGGU', disetujui_oleh: '', waktu_setuju: '' };
    });
    db.append('Opname', out);
    log(db, u.username, 'SUBMIT_OPNAME', batch + ' ' + lok + ' (' + out.length + ' item)');
    return { batch: batch, baris: out.length, selisih: out.filter(function (r) { return r.selisih !== 0; }).length };
  }
  function aListOpname(db, q) {
    var all = rows(db, 'Opname').map(clean), hm = {};
    barangList(db).forEach(function (b) { hm[b.kode] = num(b.harga); });
    if (q.batch) return { rows: all.filter(function (r) { return r.batch === q.batch; }) };
    var g = {};
    all.forEach(function (r) {
      var o = g[r.batch] = g[r.batch] || { batch: r.batch, tanggal: r.tanggal, lokasi: r.lokasi, user: r.user, status: r.status, item: 0, item_selisih: 0, nilai_selisih: 0, disetujui_oleh: r.disetujui_oleh };
      o.item++; if (num(r.selisih) !== 0) o.item_selisih++;
      o.nilai_selisih += num(r.selisih) * (hm[S(r.kode)] || 0);
    });
    return { batches: Object.keys(g).map(function (k) { g[k].nilai_selisih = Math.round(g[k].nilai_selisih); return g[k]; }).sort(function (a, b) { return a.batch < b.batch ? 1 : -1; }) };
  }
  function aApproveOpname(db, q, u) {
    var rs = rows(db, 'Opname').filter(function (r) { return r.batch === q.batch && S(r.status) === 'MENUNGGU'; });
    need(rs.length, 'Opname tidak ditemukan / sudah diproses');
    var w = now(), adj = 0;
    if (q.setuju) {
      var m = stokMap(activeTx(db)), no = 'ADJ-' + stamp(), out = [];
      rs.forEach(function (r, n) {
        var cur = r3((m[S(r.kode)] || {})[r.lokasi] || 0), qty = r3(num(r.stok_fisik) - cur);
        if (qty === 0) return;
        out.push({ id: no + '-' + (n + 1), no_trx: no, waktu: w, tanggal: S(r.tanggal), jenis: 'PENYESUAIAN', kode: S(r.kode),
          nama_barang: r.nama_barang, satuan: r.satuan, qty: qty, dari: '', ke: r.lokasi, harga: '', ref_nota: q.batch, supplier: '',
          keterangan: 'Penyesuaian opname ' + q.batch + (S(q.catatan) ? ' · ' + S(q.catatan) : ''), user: u.username, status: 'POSTED', void_oleh: '', void_alasan: '' });
      });
      if (out.length) db.append('Transaksi', out);
      adj = out.length;
    }
    db.update('Opname', function (r) { return r.batch === q.batch && S(r.status) === 'MENUNGGU'; },
      { status: q.setuju ? 'DISETUJUI' : 'DITOLAK', disetujui_oleh: u.username, waktu_setuju: w });
    log(db, u.username, q.setuju ? 'SETUJUI_OPNAME' : 'TOLAK_OPNAME', q.batch + ' (' + adj + ' penyesuaian)' + (S(q.catatan) ? ': ' + q.catatan : ''));
    refreshStokSheet(db);
    return { penyesuaian: adj };
  }

  /* ---------------- rekonsiliasi ERP / Accurate ---------------- */
  function aSaveRekon(db, q, u) {
    var cut = S(q.tanggal_cutoff) || today(), lok = q.lokasi || 'ALL', sumber = S(q.sumber) || 'Accurate';
    var m = stokMap(activeTx(db), cut), bl = stokBarang(db), byKode = {}, byNama = {};
    barangList(db).forEach(function (b) { byKode[b.kode.toUpperCase()] = b; byNama[S(b.nama).toLowerCase()] = b; });
    var appQty = function (k) { var x = m[k] || {}; return r3(lok === 'ALL' ? LOKASI.reduce(function (a, l) { return a + (x[l] || 0); }, 0) : (x[lok] || 0)); };
    var erp = {}, asing = [];
    (q.rows || []).forEach(function (r) {
      var b = byKode[S(r.kode).toUpperCase()] || byNama[S(r.nama).toLowerCase()];
      if (b) erp[b.kode] = (erp[b.kode] || 0) + num(r.qty);
      else if (S(r.kode) || S(r.nama)) asing.push(r);
    });
    var batch = 'REK-' + stamp(), w = now(), out = [];
    var mk = function (kode, nama, a, e, status) {
      return { id: batch + '-' + (out.length + 1), batch: batch, waktu: w, periode: S(q.periode), tanggal_cutoff: cut, lokasi: lok,
        sumber: sumber, kode: kode, nama_barang: nama, stok_app: a, stok_erp: e, selisih: (a === '' || e === '') ? '' : r3(a - e), status: status, keterangan: '', user: u.username };
    };
    bl.forEach(function (b) {
      var a = appQty(b.kode), has = erp.hasOwnProperty(b.kode);
      if (!has && a === 0) return;
      var e = has ? r3(erp[b.kode]) : '';
      out.push(mk(b.kode, b.nama, a, e, !has ? 'TIDAK ADA DI ' + sumber.toUpperCase() : (Math.abs(a - e) < 1e-9 ? 'COCOK' : 'SELISIH')));
    });
    asing.forEach(function (r) { out.push(mk(S(r.kode), S(r.nama), '', r3(num(r.qty)), 'TIDAK ADA DI APP')); });
    var ringkas = { total: out.length, cocok: 0, selisih: 0, lain: 0 };
    out.forEach(function (r) { if (r.status === 'COCOK') ringkas.cocok++; else if (r.status === 'SELISIH') ringkas.selisih++; else ringkas.lain++; });
    if (q.simpan) {
      db.append('Rekonsiliasi', out);
      log(db, u.username, 'REKONSILIASI', batch + ' ' + sumber + ' cutoff ' + cut + ' — ' + ringkas.selisih + ' selisih');
    }
    return { batch: q.simpan ? batch : '', rows: out, ringkasan: ringkas };
  }
  function aListRekon(db, q) {
    var all = rows(db, 'Rekonsiliasi').map(clean);
    if (q.batch) return { rows: all.filter(function (r) { return r.batch === q.batch; }) };
    var g = {};
    all.forEach(function (r) {
      var o = g[r.batch] = g[r.batch] || { batch: r.batch, waktu: r.waktu, periode: r.periode, tanggal_cutoff: r.tanggal_cutoff, lokasi: r.lokasi, sumber: r.sumber, user: r.user, item: 0, cocok: 0, selisih: 0 };
      o.item++; if (r.status === 'COCOK') o.cocok++; else o.selisih++;
    });
    return { batches: Object.keys(g).map(function (k) { return g[k]; }).sort(function (a, b) { return a.batch < b.batch ? 1 : -1; }) };
  }

  /* ---------------- router ---------------- */
  var ACTIONS = {
    logout: function (db, q, u) { db.delSession(q.token); return { ok: true }; },
    changePassword: aChangePassword,
    meta: function (db, q, u) { return { user: u, lokasi: LOKASI, lokasi_nama: LOKASI_NAMA, jenis: JENIS, barang: barangList(db).map(clean), today: today() }; },
    dashboard: aDashboard,
    stok: function (db) { return stokRows(db); },
    listTransaksi: aListTransaksi, addTransaksi: aAddTransaksi, voidTransaksi: aVoidTransaksi, addAdjustment: aAddAdjustment,
    kartuStok: aKartuStok, mutasi: aMutasi,
    listBarang: function (db) { return barangList(db).map(clean); }, saveBarang: aSaveBarang,
    submitOpname: aSubmitOpname, listOpname: aListOpname, approveOpname: aApproveOpname,
    saveRekon: aSaveRekon, listRekon: aListRekon,
    listTitipan: titipGroups, addTitipan: aAddTitipan, ambilTitipan: aAmbilTitipan, voidTitipan: aVoidTitipan, importTitipan: aImportTitipan,
    listUsers: aListUsers, saveUser: aSaveUser,
    listLog: function (db, q) {
      var from = S(q.from) || '0000', to = (S(q.to) || '9999') + ' 99';
      return rows(db, 'Log').map(clean).filter(function (l) { return S(l.waktu) >= from && S(l.waktu) <= to; }).reverse();
    }
  };

  function handle(db, req) {
    try {
      req = req || {};
      var a = req.action;
      if (a === 'ping') return { ok: true, data: { pong: true, waktu: now() } };
      if (a === 'login') return { ok: true, data: aLogin(db, req) };
      var u = db.getSession(req.token);
      if (!u) return { ok: false, code: 'AUTH', error: 'Sesi berakhir, silakan login ulang' };
      var p = PERM[a];
      if (!p) return { ok: false, error: 'Aksi tidak dikenal: ' + a };
      if (p.indexOf(u.role) < 0) return { ok: false, error: 'Akses ditolak untuk role ' + u.role };
      return { ok: true, data: ACTIONS[a](db, req, u) };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }

  return {
    handle: handle, SCHEMA: SCHEMA, TEXT_COLS: TEXT_COLS, STOK_HEADER: STOK_HEADER, LOKASI: LOKASI, LOKASI_NAMA: LOKASI_NAMA,
    JENIS: JENIS, isWrite: function (a) { return WRITE.indexOf(a) >= 0; }, ensureAdmin: ensureAdmin, refreshStokSheet: refreshStokSheet,
    sha256: sha256, today: today
  };
})();
if (typeof module !== 'undefined') module.exports = CORE;
