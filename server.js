const fs = require('fs'), path = require('path');
try { fs.readFileSync('.env', 'utf8').split('\n').forEach(l => { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2]; }); } catch (e) {}
const express = require('express'), bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken'), multer = require('multer');
const db = require('./db');

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const TEACHER_CODE = process.env.TEACHER_CODE || 'PG-TEACHER-2026';
const GOALS = ['JEE', 'NEET', 'GATE', 'UPSC', 'Web Development', 'Android', 'AI/ML'];
const UP = path.join(__dirname, 'uploads'); fs.mkdirSync(UP, { recursive: true });

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use('/uploads', express.static(UP));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.diskStorage({ destination: UP, filename: (r, f, cb) => cb(null, Date.now() + '-' + f.originalname.replace(/[^\w.-]/g, '_')) }),
  limits: { fileSize: 500 * 1024 * 1024 },
  fileFilter: (r, f, cb) => cb(null, /^video\//.test(f.mimetype))
});

// ---------- auth helpers ----------
const sign = u => jwt.sign({ id: u.id, role: u.role, name: u.name }, SECRET, { expiresIn: '7d' });
const auth = (req, res, next) => {
  try { req.user = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET); next(); }
  catch (e) { res.status(401).json({ error: 'Please log in' }); }
};
const teacherOnly = (req, res, next) => req.user.role === 'teacher' ? next() : res.status(403).json({ error: 'Teachers only' });
const wrap = fn => (req, res) => { try { fn(req, res); } catch (e) { console.error(e); res.status(500).json({ error: 'Server error' }); } };
const publicUser = u => ({ id: u.id, name: u.name, email: u.email, role: u.role, goal: u.goal });

// ---------- auth ----------
app.post('/api/auth/register', wrap((req, res) => {
  const { name, email, password, role = 'student', teacherCode } = req.body || {};
  if (!name || !email || !password || password.length < 6) return res.status(400).json({ error: 'Name, email and a 6+ char password required' });
  if (role === 'teacher' && teacherCode !== TEACHER_CODE) return res.status(403).json({ error: 'Invalid teacher code' });
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email.toLowerCase())) return res.status(409).json({ error: 'Email already registered' });
  const r = db.prepare('INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,?)').run(name.trim(), email.toLowerCase(), bcrypt.hashSync(password, 10), role === 'teacher' ? 'teacher' : 'student');
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid);
  res.json({ token: sign(u), user: publicUser(u) });
}));
app.post('/api/auth/login', wrap((req, res) => {
  const { email = '', password = '' } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(email.toLowerCase());
  if (!u || !bcrypt.compareSync(password, u.password_hash)) return res.status(401).json({ error: 'Wrong email or password' });
  res.json({ token: sign(u), user: publicUser(u) });
}));
app.get('/api/me', auth, wrap((req, res) => res.json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id)))));
app.put('/api/me/goal', auth, wrap((req, res) => {
  if (!GOALS.includes(req.body.goal)) return res.status(400).json({ error: 'Invalid goal' });
  db.prepare('UPDATE users SET goal=? WHERE id=?').run(req.body.goal, req.user.id); res.json({ ok: true });
}));
app.get('/api/goals', (req, res) => res.json(GOALS));

// ---------- courses ----------
app.get('/api/courses', auth, wrap((req, res) => {
  const { category } = req.query;
  const rows = db.prepare(`
    SELECT c.*, u.name AS teacher,
      (SELECT COUNT(*) FROM videos v WHERE v.course_id=c.id) AS total,
      (SELECT COUNT(*) FROM progress p JOIN videos v ON v.id=p.video_id WHERE v.course_id=c.id AND p.user_id=?) AS done
    FROM courses c JOIN users u ON u.id=c.teacher_id
    WHERE (? IS NULL OR c.category=?) ORDER BY c.created_at DESC`).all(req.user.id, category || null, category || null);
  res.json(rows);
}));
app.get('/api/courses/:id', auth, wrap((req, res) => {
  const c = db.prepare('SELECT c.*, u.name AS teacher FROM courses c JOIN users u ON u.id=c.teacher_id WHERE c.id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  c.videos = db.prepare(`SELECT v.id,v.title,v.url,v.position,
    EXISTS(SELECT 1 FROM progress p WHERE p.video_id=v.id AND p.user_id=?) AS completed
    FROM videos v WHERE v.course_id=? ORDER BY v.position,v.id`).all(req.user.id, c.id);
  res.json(c);
}));
app.post('/api/courses', auth, teacherOnly, wrap((req, res) => {
  const { title, category, description = '' } = req.body || {};
  if (!title || !GOALS.includes(category)) return res.status(400).json({ error: 'Title and valid category required' });
  const r = db.prepare('INSERT INTO courses(title,category,description,teacher_id) VALUES(?,?,?,?)').run(title.trim(), category, description, req.user.id);
  res.json({ id: r.lastInsertRowid });
}));
app.delete('/api/courses/:id', auth, teacherOnly, wrap((req, res) => {
  const r = db.prepare('DELETE FROM courses WHERE id=? AND teacher_id=?').run(req.params.id, req.user.id);
  res.status(r.changes ? 200 : 404).json({ ok: !!r.changes });
}));

// ---------- videos (link or file upload) ----------
app.post('/api/courses/:id/videos', auth, teacherOnly, upload.single('file'), wrap((req, res) => {
  const c = db.prepare('SELECT * FROM courses WHERE id=? AND teacher_id=?').get(req.params.id, req.user.id);
  if (!c) return res.status(404).json({ error: 'Course not found (or not yours)' });
  const title = (req.body.title || '').trim();
  const url = req.file ? '/uploads/' + req.file.filename : (req.body.url || '').trim();
  if (!title || !(req.file || /^https:\/\//.test(url))) return res.status(400).json({ error: 'Title and an https link or video file required' });
  const pos = db.prepare('SELECT COALESCE(MAX(position),0)+1 AS n FROM videos WHERE course_id=?').get(c.id).n;
  const r = db.prepare('INSERT INTO videos(course_id,title,url,position) VALUES(?,?,?,?)').run(c.id, title, url, pos);
  res.json({ id: r.lastInsertRowid });
}));
app.delete('/api/videos/:id', auth, teacherOnly, wrap((req, res) => {
  const r = db.prepare('DELETE FROM videos WHERE id=? AND course_id IN (SELECT id FROM courses WHERE teacher_id=?)').run(req.params.id, req.user.id);
  res.json({ ok: !!r.changes });
}));

// ---------- progress ----------
app.post('/api/videos/:id/complete', auth, wrap((req, res) => {
  db.prepare('INSERT OR IGNORE INTO progress(user_id,video_id) VALUES(?,?)').run(req.user.id, req.params.id); res.json({ ok: true });
}));
app.delete('/api/videos/:id/complete', auth, wrap((req, res) => {
  db.prepare('DELETE FROM progress WHERE user_id=? AND video_id=?').run(req.user.id, req.params.id); res.json({ ok: true });
}));
app.get('/api/progress', auth, wrap((req, res) => {
  const row = db.prepare(`SELECT COUNT(v.id) AS total, COUNT(p.video_id) AS done FROM videos v
    JOIN courses c ON c.id=v.course_id LEFT JOIN progress p ON p.video_id=v.id AND p.user_id=?
    WHERE (? IS NULL OR c.category=?)`).get(req.user.id, req.query.category || null, req.query.category || null);
  res.json({ ...row, percent: row.total ? Math.round(row.done * 100 / row.total) : 0 });
}));

// ---------- teacher analytics ----------
app.get('/api/teacher/stats', auth, teacherOnly, wrap((req, res) => {
  res.json(db.prepare(`SELECT c.id, c.title, c.category,
    (SELECT COUNT(*) FROM videos WHERE course_id=c.id) AS videos,
    (SELECT COUNT(DISTINCT p.user_id) FROM progress p JOIN videos v ON v.id=p.video_id WHERE v.course_id=c.id) AS students,
    (SELECT COUNT(*) FROM progress p JOIN videos v ON v.id=p.video_id WHERE v.course_id=c.id) AS completions
    FROM courses c WHERE c.teacher_id=?`).all(req.user.id));
}));

// ---------- AI doubt chatbot (API key stays on the server) ----------
app.get('/api/chat/history', auth, wrap((req, res) => {
  res.json(db.prepare('SELECT role,content FROM chat_messages WHERE user_id=? ORDER BY id DESC LIMIT 20').all(req.user.id).reverse());
}));
app.post('/api/chat', auth, async (req, res) => {
  try {
    const { message, videoId } = req.body || {};
    if (!message) return res.status(400).json({ error: 'Message required' });
    if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: 'Chatbot not configured (set ANTHROPIC_API_KEY)' });
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    const v = videoId && db.prepare('SELECT v.title vt, c.title ct, c.category FROM videos v JOIN courses c ON c.id=v.course_id WHERE v.id=?').get(videoId);
    const hist = db.prepare('SELECT role,content FROM chat_messages WHERE user_id=? ORDER BY id DESC LIMIT 10').all(u.id).reverse();
    const system = `You are PG Doubt Assistant inside the e-learning app PG Learning. Student goal: ${u.goal || 'general'}.` +
      (v ? ` They are watching "${v.vt}" in course "${v.ct}" (${v.category}).` : '') +
      ' Explain clearly in short steps with examples. Stay on study topics. Reply in the student\'s language.';
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: process.env.CLAUDE_MODEL || 'claude-sonnet-5-5', max_tokens: 1000, system, messages: [...hist, { role: 'user', content: message }] })
    });
    const data = await r.json();
    if (!r.ok) return res.status(502).json({ error: data.error?.message || 'AI error' });
    const reply = data.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    const ins = db.prepare('INSERT INTO chat_messages(user_id,video_id,role,content) VALUES(?,?,?,?)');
    ins.run(u.id, videoId || null, 'user', message); ins.run(u.id, videoId || null, 'assistant', reply);
    res.json({ reply });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Chat failed' }); }
});

// ---------- seed demo data on first run ----------
if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
  const t = db.prepare('INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,?)').run('PG Faculty', 'teacher@pg.com', bcrypt.hashSync('teacher123', 10), 'teacher').lastInsertRowid;
  const mk = (title, cat, desc, vids) => {
    const cid = db.prepare('INSERT INTO courses(title,category,description,teacher_id) VALUES(?,?,?,?)').run(title, cat, desc, t).lastInsertRowid;
    vids.forEach(([vt, url], i) => db.prepare('INSERT INTO videos(course_id,title,url,position) VALUES(?,?,?,?)').run(cid, vt, url, i + 1));
  };
  mk('Physics for JEE: Mechanics', 'JEE', 'Kinematics, laws of motion, work-energy.', [['Introduction to Kinematics', 'https://www.youtube.com/watch?v=ZM8ECpBuQYE'], ["Newton's Laws", 'https://www.youtube.com/watch?v=kKKM8Y-u7ds']]);
  mk('GATE CS: Data Structures', 'GATE', 'Arrays, lists, trees, graphs.', [['Data Structures Overview', 'https://www.youtube.com/watch?v=RBSGKlAvoiM']]);
  mk('Full-Stack Web Development', 'Web Development', 'HTML, CSS, JS, Node, DB.', [['HTML & CSS Crash Course', 'https://www.youtube.com/watch?v=mU6anWqZJcc'], ['JavaScript Basics', 'https://www.youtube.com/watch?v=PkZNo7MFNFg']]);
  mk('Android with Kotlin', 'Android', 'Build your first Android app.', [['Kotlin for Beginners', 'https://www.youtube.com/watch?v=F9UC9DY-vIU']]);
  mk('Machine Learning Foundations', 'AI/ML', 'Core ML concepts.', [['Machine Learning Intro', 'https://www.youtube.com/watch?v=ukzFI9rgwfU']]);
  mk('NEET Biology: Cell', 'NEET', 'Cell biology essentials.', [['The Cell', 'https://www.youtube.com/watch?v=URUJD5NEXC8']]);
  console.log('Seeded demo data. Teacher login: teacher@pg.com / teacher123');
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('PG Learning running on http://localhost:' + PORT));
