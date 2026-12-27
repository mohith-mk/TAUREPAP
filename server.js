require('dotenv').config();
const path = require('path'), rateLimit = require('express-rate-limit');
const express = require('express'), mongoose = require('mongoose'), multer = require('multer');
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken'), { parse } = require('csv-parse/sync');
const { MONGO_URI, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD, PORT = 3000 } = process.env;
if (!MONGO_URI || !JWT_SECRET) throw new Error('Set MONGO_URI and JWT_SECRET in .env');

const DESIGNATIONS = ['Assistant Professor', 'Associate Professor', 'Professor'];
const DEPARTMENTS = ['SOT', 'SOHS', 'SOM', 'NURSING', 'AIMSR'];
const { Schema, model } = mongoose;

const User = model('User', new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true, select: false },
  role: { type: String, enum: ['admin', 'faculty'], default: 'faculty' },
  designation: { type: String, enum: DESIGNATIONS, required() { return this.role === 'faculty'; } },
  department: { type: String, enum: DEPARTMENTS, required() { return this.role === 'faculty'; } },
  powers: {
    upload: { type: Boolean, default: true },
    edit: { type: Boolean, default: true },
    delete: { type: Boolean, default: true }
  }
}, { timestamps: true }));

const Paper = model('Paper', new Schema({
  owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  title: { type: String, required: true, trim: true },
  authors: String, journal: String, keywords: String, doi: String,
  year: { type: Number, min: 1900, max: 2100 },
  fileName: String
}, { timestamps: true }));

// PDFs live in their own collection so paper lists stay fast
const File = model('File', new Schema({ _id: Schema.Types.ObjectId, data: Buffer }));

const app = express();
app.use(express.json());
app.set('trust proxy', 1); // Render runs behind a proxy
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req, res) => res.sendStatus(mongoose.connection.readyState === 1 ? 200 : 503));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const str = v => (typeof v === 'string' ? v.trim() : '');
const rx = v => new RegExp(str(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

async function auth(req, res, next) {
  try {
    const { id } = jwt.verify((req.headers.authorization || '').slice(7), JWT_SECRET);
    req.user = await User.findById(id);
  } catch { req.user = null; }
  if (!req.user) return res.status(401).json({ error: 'Please sign in' });
  next();
}
const isAdmin = req => req.user.role === 'admin';
const admin = (req, res, next) => (isAdmin(req) ? next() : res.status(403).json({ error: 'Admins only' }));
const need = (req, power) => { if (!isAdmin(req) && !req.user.powers[power]) fail(403, `You do not have ${power} permission`); };

const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, skipSuccessfulRequests: true,
  message: { error: 'Too many attempts. Try again in 15 minutes' } });
app.post('/api/login', loginLimit, async (req, res) => {
  const user = await User.findOne({ email: str(req.body.email).toLowerCase() }).select('+password');
  if (!user || !(await bcrypt.compare(str(req.body.password), user.password))) fail(401, 'Wrong email or password');
  res.json({ token: jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: '8h' }) });
});
app.use('/api', auth);
app.get('/api/me', (req, res) => res.json({ user: req.user, DESIGNATIONS, DEPARTMENTS }));
app.put('/api/me/password', async (req, res) => {
  if (str(req.body.password).length < 8) fail(400, 'Use at least 8 characters');
  await User.updateOne({ _id: req.user._id }, { password: await bcrypt.hash(str(req.body.password), 10) });
  res.json({ ok: true });
});

// ---- Users (admin only) ----
app.get('/api/users', admin, async (req, res) => {
  const { q, department, designation, sort, dir } = req.query, filter = {};
  if (str(q)) filter.$or = [{ name: rx(q) }, { email: rx(q) }];
  if (str(department)) filter.department = str(department);
  if (str(designation)) filter.designation = str(designation);
  const key = ['name', 'designation', 'department'].includes(sort) ? sort : 'name';
  res.json(await User.find(filter).sort({ [key]: dir === 'desc' ? -1 : 1 }));
});
async function saveUser(req, res) {
  const b = req.body;
  const user = req.params.id ? await User.findById(req.params.id) : new User();
  if (!user) fail(404, 'User not found');
  if (user.id === req.user.id && b.role !== 'admin') fail(400, 'You cannot remove your own admin role');
  for (const k of ['name', 'email', 'role', 'designation', 'department']) if (str(b[k])) user[k] = str(b[k]);
  if (b.powers) user.powers = b.powers;
  if (str(b.password)) {
    if (str(b.password).length < 8) fail(400, 'Password needs at least 8 characters');
    user.password = await bcrypt.hash(str(b.password), 10);
  }
  await user.save();
  res.json({ ok: true });
}
app.post('/api/users', admin, saveUser);
app.put('/api/users/:id', admin, saveUser);
app.delete('/api/users/:id', admin, async (req, res) => {
  if (req.params.id === req.user.id) fail(400, 'You cannot delete yourself');
  const ids = await Paper.find({ owner: req.params.id }).distinct('_id');
  await File.deleteMany({ _id: { $in: ids } });
  await Paper.deleteMany({ _id: { $in: ids } });
  await User.findByIdAndDelete(req.params.id);
  res.json({ ok: true });
});

// ---- Papers ----
async function findPapers(query) {
  const { q, department, designation, year, sort, dir, mine } = query, and = [];
  if (str(q)) {
    const people = await User.find({ name: rx(q) }).distinct('_id');
    and.push({ $or: [...['title', 'authors', 'journal', 'keywords', 'doi'].map(k => ({ [k]: rx(q) })), { owner: { $in: people } }] });
  }
  if (str(department) || str(designation)) {
    const f = {};
    if (str(department)) f.department = str(department);
    if (str(designation)) f.designation = str(designation);
    and.push({ owner: { $in: await User.find(f).distinct('_id') } });
  }
  if (Number(year)) and.push({ year: Number(year) });
  if (mine) and.push({ owner: mine });
  const list = await Paper.find(and.length ? { $and: and } : {}).populate('owner', 'name email designation department').lean();
  const value = p => (['name', 'designation', 'department'].includes(sort) ? p.owner?.[sort]
    : p[['title', 'year'].includes(sort) ? sort : 'createdAt']) ?? '';
  return list.sort((a, b) => {
    const x = value(a), y = value(b);
    return (x > y ? 1 : x < y ? -1 : 0) * (dir === 'desc' ? -1 : 1);
  });
}
const scoped = req => ({ ...req.query, mine: req.query.mine === '1' ? req.user._id : null });
app.get('/api/papers', async (req, res) => res.json(await findPapers(scoped(req))));

const FIELDS = ['title', 'authors', 'journal', 'year', 'keywords', 'doi'];
async function ownerFor(req, email) {
  if (!isAdmin(req) || !str(email)) return req.user._id;
  const u = await User.findOne({ email: str(email).toLowerCase() });
  return u ? u._id : fail(400, `No user with email ${str(email)}`);
}
async function ownPaper(req) {
  const p = await Paper.findById(req.params.id);
  if (!p) fail(404, 'Paper not found');
  if (!isAdmin(req) && !p.owner.equals(req.user._id)) fail(403, 'This is not your paper');
  return p;
}
async function savePaper(req, res) {
  need(req, req.params.id ? 'edit' : 'upload');
  const paper = req.params.id ? await ownPaper(req) : new Paper({ owner: await ownerFor(req, req.body.ownerEmail) });
  for (const k of FIELDS) if (req.body[k] !== undefined) paper[k] = str(req.body[k]) || undefined;
  if (req.file) {
    if (req.file.buffer.subarray(0, 5).toString() !== '%PDF-') fail(400, 'Only PDF files are allowed');
    paper.fileName = req.file.originalname;
  }
  await paper.save();
  if (req.file) await File.updateOne({ _id: paper._id }, { data: req.file.buffer }, { upsert: true });
  res.json({ ok: true });
}
app.post('/api/papers', upload.single('pdf'), savePaper);
app.put('/api/papers/:id', upload.single('pdf'), savePaper);
app.delete('/api/papers/:id', async (req, res) => {
  need(req, 'delete');
  const p = await ownPaper(req);
  await File.deleteOne({ _id: p._id });
  await p.deleteOne();
  res.json({ ok: true });
});
app.get('/api/papers/:id/pdf', async (req, res) => {
  const [p, f] = await Promise.all([Paper.findById(req.params.id), File.findById(req.params.id)]);
  if (!p || !f) fail(404, 'No PDF uploaded');
  res.attachment(p.fileName).type('pdf').send(f.data);
});

// ---- Import / export (CSV) ----
// The leading quote stops spreadsheets running a cell as a formula
const cell = v => `"${String(v ?? '').replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
app.get('/api/export', async (req, res) => {
  const cols = [...FIELDS, 'ownerName', 'ownerEmail', 'designation', 'department'];
  const rows = (await findPapers(scoped(req))).map(p => ({ ...p, ownerName: p.owner?.name,
    ownerEmail: p.owner?.email, designation: p.owner?.designation, department: p.owner?.department }));
  res.attachment('papers.csv').send('\ufeff' + [cols, ...rows.map(r => cols.map(c => r[c]))].map(r => r.map(cell).join(',')).join('\r\n'));
});
app.post('/api/import', upload.single('csv'), async (req, res) => {
  need(req, 'upload');
  if (!req.file) fail(400, 'Choose a CSV file');
  const rows = parse(req.file.buffer, { columns: true, bom: true, skip_empty_lines: true, trim: true });
  let added = 0; const errors = [];
  for (const [i, row] of rows.entries()) {
    try {
      const data = { owner: await ownerFor(req, row.ownerEmail) };
      for (const k of FIELDS) if (row[k]) data[k] = row[k];
      if (await Paper.exists({ owner: data.owner, title: str(data.title) })) fail(400, 'Already exists');
      await Paper.create(data); added++;
    } catch (e) { errors.push(`Row ${i + 2}: ${e.message}`); }
  }
  res.json({ added, errors });
});

app.use((err, req, res, next) => {
  const status = err.status || (err.code === 11000 || ['ValidationError', 'CastError', 'MulterError'].includes(err.name) || err.code?.startsWith?.('CSV_') ? 400 : 500);
  if (status === 500) console.error(err);
  res.status(status).json({ error: err.code === 11000 ? 'That email is already registered' : status === 500 ? 'Server error' : err.message });
});

(async () => {
  await mongoose.connect(MONGO_URI);
  if (!(await User.exists({ role: 'admin' }))) {
    if (!ADMIN_EMAIL || !ADMIN_PASSWORD) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD for the first run');
    await User.create({ name: 'Administrator', email: ADMIN_EMAIL, role: 'admin', password: await bcrypt.hash(ADMIN_PASSWORD, 10) });
  }
  app.listen(PORT, () => console.log(`http://localhost:${PORT}`));
})();
