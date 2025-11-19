// 1. Impor library yang diperlukan
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const mysql = require('mysql2/promise');
const session = require('express-session'); // (BARU) Untuk sesi login admin

// 2. Inisialisasi aplikasi Express
const app = express();
const port = 3000;

// 3. Setup Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true })); // Agar bisa baca form HTML standar
app.use(express.static(path.join(__dirname, 'public')));

// (BARU) Setup Session untuk Admin
app.use(session({
    secret: 'rahasia_negara_api', // Ganti dengan string acak
    resave: false,
    saveUninitialized: true,
    cookie: { maxAge: 3600000 } // Sesi berlaku 1 jam
}));

// 4. Konfigurasi Koneksi Database MySQL
const pool = mysql.createPool({
    host: 'localhost',
    user: 'root',
    password: 'Arsyan290105', // Password Anda
    database: 'dbsistemapikey', // Pastikan nama DB sesuai
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

// 5. Fungsi Helper
function generateServerApiKey(length = 32) {
    return crypto.randomBytes(length).toString('hex');
}

// --- ROUTES HALAMAN (Frontend) ---

// Halaman Utama (Menu)
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Halaman Register User
app.get('/register-user', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'register-user.html'));
});

// Halaman Register Admin
app.get('/register-admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'register-admin.html'));
});

// Halaman Login Admin
app.get('/login', (req, res) => {
    if (req.session.adminId) {
        return res.redirect('/dashboard'); // Jika sudah login, lempar ke dashboard
    }
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// Halaman Dashboard (PROTECTED)
app.get('/dashboard', (req, res) => {
    // Cek apakah admin sudah login
    if (!req.session.adminId) {
        return res.redirect('/login');
    }
    res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});


// --- ROUTES API (Backend Logic) ---

// 1. API Register Admin
app.post('/api/admin/register', async (req, res) => {
    const { email, password } = req.body;
    try {
        // Catatan: Di production, password WAJIB di-hash (misal pakai bcrypt)
        await pool.query('INSERT INTO admin (email, password) VALUES (?, ?)', [email, password]);
        res.json({ success: true, message: 'Admin berhasil didaftarkan' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Email mungkin sudah terdaftar' });
    }
});

// 2. API Login Admin
app.post('/api/admin/login', async (req, res) => {
    const { email, password } = req.body;
    try {
        const [rows] = await pool.query('SELECT * FROM admin WHERE email = ? AND password = ?', [email, password]);
        
        if (rows.length > 0) {
            req.session.adminId = rows[0].id; // Set sesi login
            req.session.email = rows[0].email;
            res.json({ success: true });
        } else {
            res.status(401).json({ success: false, message: 'Email atau Password salah' });
        }
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server Error' });
    }
});

// 3. API Logout
app.post('/api/admin/logout', (req, res) => {
    req.session.destroy();
    res.json({ success: true });
});

// 4. API Register USER (Dapat API Key)
app.post('/api/user/register', async (req, res) => {
    const { first_name, last_name, email } = req.body;

    if (!first_name || !email) {
        return res.status(400).json({ success: false, message: 'Data tidak lengkap' });
    }

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction(); // Mulai transaksi agar aman

        // A. Generate Key Baru
        const newKey = generateServerApiKey();
        
        // B. Simpan Key ke tabel api_keys
        const [keyResult] = await connection.query(
            'INSERT INTO api_keys (key_value) VALUES (?)', 
            [newKey]
        );
        const apiKeyId = keyResult.insertId;

        // C. Simpan User dan hubungkan dengan ID Key
        await connection.query(
            'INSERT INTO users (first_name, last_name, email, api_key_id) VALUES (?, ?, ?, ?)',
            [first_name, last_name, email, apiKeyId]
        );

        await connection.commit(); // Simpan perubahan permanen

        // D. Kembalikan Key ke User
        res.status(201).json({ success: true, apiKey: newKey });

    } catch (error) {
        await connection.rollback(); // Batalkan jika ada error
        console.error(error);
        res.status(500).json({ success: false, message: 'Gagal mendaftar (Email mungkin duplikat)' });
    } finally {
        connection.release();
    }
});

// 5. API Data Dashboard (Hanya Admin)
app.get('/api/admin/users', async (req, res) => {
    if (!req.session.adminId) return res.status(403).json({ error: 'Unauthorized' });

    try {
        // Join tabel users dan api_keys untuk ditampilkan di dashboard
        const [rows] = await pool.query(`
            SELECT users.id, users.first_name, users.last_name, users.email, api_keys.key_value, users.created_at 
            FROM users 
            LEFT JOIN api_keys ON users.api_key_id = api_keys.id
            ORDER BY users.created_at DESC
        `);
        res.json({ success: true, data: rows });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Gagal mengambil data' });
    }
});

// 6. API Hapus User (Hanya Admin)
app.delete('/api/admin/users/:id', async (req, res) => {
    if (!req.session.adminId) return res.status(403).json({ error: 'Unauthorized' });
    
    const userId = req.params.id;
    
    // Opsional: Hapus key-nya juga jika perlu, tapi di sini kita hapus user saja
    // Karena ON DELETE SET NULL, key akan tetap ada tapi user hilang.
    // Jika ingin menghapus key juga, logicnya harus cari key_id dulu lalu delete dari api_keys.
    
    try {
        await pool.query('DELETE FROM users WHERE id = ?', [userId]);
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Gagal menghapus user' });
    }
});

// 7. Check API (Untuk Postman/Client Lain)
app.post('/checkapi', async (req, res) => {
    const { apikey } = req.body;
    if (!apikey) return res.status(400).json({ success: false, message: 'API key required' });

    try {
        const [rows] = await pool.query('SELECT * FROM api_keys WHERE key_value = ?', [apikey]);
        if (rows.length > 0) {
            return res.json({ success: true, message: 'Valid API key' });
        } else {
            return res.status(404).json({ success: false, message: 'Invalid API key' });
        }
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server Error' });
    }
});

// Jalankan Server
app.listen(port, () => {
    console.log(`Server berjalan di http://localhost:${port}`);
});