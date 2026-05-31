const express = require('express');
const multer = require('multer');
const Tesseract = require('tesseract.js');
const path = require('path');
const fs = require('fs');

const app = express();

// 配置图片存储
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const dir = 'public/images';
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    cb(null, dir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname);
    cb(null, Date.now() + '_' + Math.random().toString(36).slice(2, 11) + ext);
  }
});

const upload = multer({ storage: storage });

app.use(require('compression')());
app.use(express.static('public'));
app.use(express.json());

// ========== Token 管理 ==========
const TOKENS_FILE = './tokens.db.json';

function loadTokens() {
  try {
    if (fs.existsSync(TOKENS_FILE)) {
      return JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf-8'));
    }
  } catch (e) {}
  return {};
}

function saveTokens(tokens) {
  fs.writeFileSync(TOKENS_FILE, JSON.stringify(tokens, null, 2), 'utf-8');
}

function generateToken(userId, role) {
  const token = role + '_' + userId + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 11);
  const tokens = loadTokens();
  tokens[token] = { userId: userId, role: role, createdAt: Date.now() };
  saveTokens(tokens);
  return token;
}

function verifyToken(token) {
  if (!token) return null;
  const tokens = loadTokens();
  return tokens[token] || null;
}

function revokeToken(token) {
  const tokens = loadTokens();
  delete tokens[token];
  saveTokens(tokens);
}

// 认证中间件：从请求头提取 token，注入 req.userInfo
function authMiddleware(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: '未登录' });
  }
  const token = authHeader.slice(7);
  const tokenInfo = verifyToken(token);
  if (!tokenInfo) {
    return res.status(401).json({ success: false, error: '登录已过期，请重新登录' });
  }
  req.tokenInfo = tokenInfo;
  req.token = token;
  next();
}

// ========== 数据库操作 ==========
const DATA_DIR = './data';
const USERS_FILE = './users.db.json';
const DISCUSSIONS_FILE = DATA_DIR + '/discussions.json';

// 确保数据目录存在
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// 题目按年级分文件存储
function questionsFile(grade) { return DATA_DIR + '/questions_' + grade + '.json'; }

function loadQuestionsByGrade(grade) {
  try {
    var f = questionsFile(grade);
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf-8'));
  } catch (e) {}
  return [];
}

function saveQuestionsByGrade(grade, questions) {
  fs.writeFileSync(questionsFile(grade), JSON.stringify(questions, null, 2), 'utf-8');
}

// 加载全部题目（搜索等场景，带缓存）
var _allQuestionsCache = null;
var _cacheTime = 0;
function loadAllQuestions() {
  var now = Date.now();
  if (_allQuestionsCache && (now - _cacheTime < 30000)) return _allQuestionsCache;
  var all = [];
  ['7','8','9'].forEach(function(g) { all = all.concat(loadQuestionsByGrade(g)); });
  _allQuestionsCache = all;
  _cacheTime = now;
  return all;
}

// 讨论数据
function loadDiscussions() {
  try {
    if (fs.existsSync(DISCUSSIONS_FILE)) return JSON.parse(fs.readFileSync(DISCUSSIONS_FILE, 'utf-8'));
  } catch (e) {}
  return [];
}

function saveDiscussions(discussions) {
  fs.writeFileSync(DISCUSSIONS_FILE, JSON.stringify(discussions, null, 2), 'utf-8');
}

// 分页工具
function paginate(arr, page, limit) {
  page = Math.max(1, parseInt(page) || 1);
  limit = Math.min(100, Math.max(1, parseInt(limit) || 30));
  var total = arr.length;
  var start = (page - 1) * limit;
  var items = arr.slice(start, start + limit);
  return { items: items, total: total, page: page, limit: limit, hasMore: start + limit < total };
}

// ========== 用户数据库操作 ==========
function loadUsers() {
  try {
    if (fs.existsSync(USERS_FILE)) {
      return JSON.parse(fs.readFileSync(USERS_FILE, 'utf-8'));
    }
  } catch (e) {}
  return [];
}

function saveUsers(users) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), 'utf-8');
}

// ========== 用户API ==========

// 用户注册
app.post('/api/user/register', (req, res) => {
  try {
    const { username, nickname, password } = req.body;
    
    if (!username || !nickname || !password) {
      return res.status(400).json({ success: false, error: '用户名、昵称和密码不能为空' });
    }
    
    if (password.length < 6) {
      return res.status(400).json({ success: false, error: '密码至少6位' });
    }
    
    const users = loadUsers();
    
    // 检查用户名是否已存在
    if (users.find(u => u.username === username)) {
      return res.status(400).json({ success: false, error: '用户名已存在' });
    }
    
    const newUser = {
      id: Date.now(),
      username: username,
      nickname: nickname,
      password: password, // 实际生产环境应该加密
      createdAt: new Date().toISOString()
    };
    
    users.push(newUser);
    saveUsers(users);

    const token = generateToken(newUser.id, 'user');

    res.json({
      success: true,
      token: token,
      userInfo: {
        id: newUser.id,
        username: newUser.username,
        nickname: newUser.nickname
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 用户登录
app.post('/api/user/login', (req, res) => {
  try {
    const { username, password } = req.body;
    
    if (!username || !password) {
      return res.status(400).json({ success: false, error: '用户名和密码不能为空' });
    }
    
    const users = loadUsers();
    const user = users.find(u => u.username === username && u.password === password);
    
    if (!user) {
      return res.status(401).json({ success: false, error: '用户名或密码错误' });
    }

    const token = generateToken(user.id, 'user');

    res.json({
      success: true,
      token: token,
      userInfo: {
        id: user.id,
        username: user.username,
        nickname: user.nickname
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 获取用户提问列表（需登录）
app.get('/api/user/discussions', authMiddleware, (req, res) => {
  try {
    const userId = req.tokenInfo.userId;

    const questions = loadDiscussions();
    const userDiscussions = questions.filter(q =>
      q.userId && String(q.userId) === String(userId)
    );

    res.json({ success: true, discussions: userDiscussions });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 获取用户信息（需登录）
app.get('/api/user/info', authMiddleware, (req, res) => {
  try {
    const userId = req.tokenInfo.userId;

    const users = loadUsers();
    const user = users.find(u => String(u.id) === String(userId));

    if (!user) {
      return res.status(404).json({ success: false, error: '用户不存在' });
    }

    res.json({
      success: true,
      userInfo: {
        id: user.id,
        username: user.username,
        nickname: user.nickname
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 退出登录
app.post('/api/user/logout', (req, res) => {
  try {
    const authHeader = req.headers['authorization'];
    if (authHeader && authHeader.startsWith('Bearer ')) {
      revokeToken(authHeader.slice(7));
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 验证 token 是否有效
app.get('/api/user/verify', authMiddleware, (req, res) => {
  res.json({ success: true, userId: req.tokenInfo.userId });
});

// ========== 教学大纲 CRUD ==========
const OUTLINE_FILE = './outline.db.json';

function loadOutline() {
  try {
    if (fs.existsSync(OUTLINE_FILE)) {
      return JSON.parse(fs.readFileSync(OUTLINE_FILE, 'utf-8'));
    }
  } catch (e) {}
  return null;
}

function saveOutline(data) {
  fs.writeFileSync(OUTLINE_FILE, JSON.stringify(data, null, 2), 'utf-8');
}

// 获取完整大纲
app.get('/api/outline', (req, res) => {
  try {
    const outline = loadOutline();
    if (!outline) return res.json({ success: false, error: '大纲数据不存在' });
    res.json({ success: true, data: outline });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 保存完整大纲（用于批量更新）
app.post('/api/outline', (req, res) => {
  try {
    saveOutline(req.body);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 新增章节
app.post('/api/outline/chapter', (req, res) => {
  try {
    const { grade, semester, chapter } = req.body;
    if (!grade || !semester || !chapter) {
      return res.status(400).json({ success: false, error: '参数不完整' });
    }
    const outline = loadOutline();
    if (!outline || !outline[grade] || !outline[grade][semester]) {
      return res.status(400).json({ success: false, error: '年级或学期不存在' });
    }
    chapter.id = chapter.id || (grade + '-' + Date.now());
    outline[grade][semester].chapters.push(chapter);
    saveOutline(outline);
    res.json({ success: true, chapter: chapter });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 更新章节
app.put('/api/outline/chapter/:id', (req, res) => {
  try {
    const chapterId = req.params.id;
    const { grade, semester, chapter } = req.body;
    const outline = loadOutline();
    if (!outline) return res.status(404).json({ success: false, error: '大纲不存在' });

    let found = false;
    for (const g of [grade]) {
      for (const sem of [semester]) {
        if (!outline[g] || !outline[g][sem]) continue;
        const idx = outline[g][sem].chapters.findIndex(c => c.id === chapterId);
        if (idx >= 0) {
          outline[g][sem].chapters[idx] = { ...outline[g][sem].chapters[idx], ...chapter, id: chapterId };
          found = true;
          break;
        }
      }
      if (found) break;
    }
    if (!found) return res.status(404).json({ success: false, error: '章节不存在' });
    saveOutline(outline);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 删除章节
app.delete('/api/outline/chapter/:id', (req, res) => {
  try {
    const chapterId = req.params.id;
    const outline = loadOutline();
    if (!outline) return res.status(404).json({ success: false, error: '大纲不存在' });

    let found = false;
    for (const gradeKey of Object.keys(outline)) {
      const g = outline[gradeKey];
      for (const semKey of ['first', 'second']) {
        if (!g[semKey]) continue;
        const before = g[semKey].chapters.length;
        g[semKey].chapters = g[semKey].chapters.filter(c => c.id !== chapterId);
        if (g[semKey].chapters.length < before) found = true;
      }
    }
    if (!found) return res.status(404).json({ success: false, error: '章节不存在' });
    saveOutline(outline);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 纯图片上传接口（不OCR，仅保存图片）
app.post('/api/upload', upload.single('image'), (req, res) => {
  try {
    if (!req.file) {
      return res.json({ success: false, error: '请上传图片' });
    }
    const imageUrl = '/images/' + path.basename(req.file.path);
    res.json({ success: true, imageUrl: imageUrl });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// OCR 识别接口
app.post('/api/ocr', upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.json({ success: false, error: '请上传图片' });
    }

    const imagePath = req.file.path;
    const { data } = await Tesseract.recognize(imagePath, 'chi_sim+eng');

    // 获取图片相对路径（用于前端访问）
    const imageUrl = '/images/' + path.basename(req.file.path);

    res.json({
      success: true,
      text: data.text,
      imageUrl: imageUrl
    });
  } catch (error) {
    // 如果失败，删除已保存的图片
    if (req.file && req.file.path) {
      fs.unlinkSync(req.file.path);
    }
    res.json({
      success: false,
      error: error.message
    });
  }
});

// ========== 题库API（type='question'） ==========

// 保存题目接口
app.post('/api/questions', (req, res) => {
  try {
    const { ocrText, grade, chapter, imageUrl, knowledgePoints, mistakePoints, type } = req.body;
    
    // 如果type是discussion，创建讨论
    if (type === 'discussion') {
      const discussions = loadDiscussions();
      const newDiscussion = {
        id: Date.now(),
        type: 'discussion',
        content: req.body.content || ocrText || '',
        imageUrl: imageUrl || '',
        createdAt: new Date().toISOString()
      };
      discussions.unshift(newDiscussion);
      saveDiscussions(discussions);
      return res.json({ success: true, id: newDiscussion.id });
    }

    // 否则创建题目
    if (!chapter || !grade) {
      return res.status(400).json({ success: false, error: '请选择年级和章节' });
    }

    const questions = loadQuestionsByGrade(grade);
    const newQuestion = {
      id: Date.now(),
      type: 'question',
      ocrText: ocrText || '',
      grade: grade,
      chapter: chapter,
      imageUrl: imageUrl || '',
      knowledgePoints: knowledgePoints || '',
      mistakePoints: mistakePoints || '',
      createdAt: new Date().toISOString()
    };

    questions.unshift(newQuestion);
    saveQuestionsByGrade(grade, questions);
    _allQuestionsCache = null;

    res.json({ success: true, id: newQuestion.id });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 获取题目列表（支持分页和按年级过滤）
app.get('/api/questions', (req, res) => {
  try {
    const grade = req.query.grade;
    const page = req.query.page;
    const limit = req.query.limit;
    let questions;
    if (grade) {
      questions = loadQuestionsByGrade(grade);
    } else {
      questions = loadAllQuestions().filter(q => q.type !== 'discussion');
    }
    // 章节+知识点精确过滤
    if (req.query.chapter) {
      questions = questions.filter(q => q.chapter === req.query.chapter);
    }
    if (req.query.knowledgePoint) {
      questions = questions.filter(q => q.knowledgePoint === req.query.knowledgePoint);
    }

    // 有 page 参数时返回分页数据，否则返回全部
    if (page) {
      const result = paginate(questions, page, limit);
      const items = result.items.map(function(q) {
        return { id: q.id, grade: q.grade, chapter: q.chapter,
          knowledgePoint: q.knowledgePoint || '',
          ocrText: q.ocrText, imageUrl: q.imageUrl || '', createdAt: q.createdAt };
      });
      return res.json({ success: true, data: items, total: result.total, hasMore: result.hasMore });
    }

    // 不分页：精简字段返回全量
    const items = questions.map(function(q) {
      return { id: q.id, grade: q.grade, chapter: q.chapter,
        knowledgePoint: q.knowledgePoint || '',
        ocrText: q.ocrText, imageUrl: q.imageUrl || '', createdAt: q.createdAt };
    });
    res.json({ success: true, data: items });
  } catch (error) {
    res.json({ success: false, error: error.message });
  }
});

// 获取题目目录树（极轻量，按章节→知识点返回结构+数量）
app.get('/api/questions/tree', (req, res) => {
  try {
    const grade = req.query.grade;
    if (!grade) return res.json({ success: false, error: '需要 grade 参数' });
    const questions = loadQuestionsByGrade(grade);
    const tree = [];
    const chMap = {};
    questions.forEach(function(q) {
      var chName = q.chapter || '其他';
      if (!chMap[chName]) {
        chMap[chName] = { name: chName, questionCount: 0, kpMap: {} };
        tree.push(chMap[chName]);
      }
      var kpName = q.knowledgePoint || '其他';
      if (!chMap[chName].kpMap[kpName]) {
        chMap[chName].kpMap[kpName] = { name: kpName, count: 0 };
      }
      chMap[chName].kpMap[kpName].count++;
      chMap[chName].questionCount++;
    });
    // 转换 kpMap 为数组
    tree.forEach(function(ch) {
      ch.knowledgePoints = [];
      for (var k in ch.kpMap) ch.knowledgePoints.push(ch.kpMap[k]);
      delete ch.kpMap;
    });
    res.json({ success: true, tree: tree, total: questions.length });
  } catch (error) {
    res.json({ success: false, error: error.message });
  }
});

// 获取各年级题目统计
app.get('/api/questions/stats', (req, res) => {
  try {
    const stats = {};
    ['7','8','9'].forEach(function(g) {
      var qs = loadQuestionsByGrade(g);
      stats[g] = { grade: g, total: qs.length, chapters: {} };
      qs.forEach(function(q) {
        var ch = q.chapter || '其他';
        stats[g].chapters[ch] = (stats[g].chapters[ch] || 0) + 1;
      });
    });
    res.json({ success: true, stats: stats });
  } catch (error) {
    res.json({ success: false, error: error.message });
  }
});

// ========== 讨论/提问API ==========

// 获取讨论列表（分页）
app.get('/api/discussions', (req, res) => {
  try {
    const page = req.query.page;
    const limit = req.query.limit;
    const discussions = loadDiscussions();
    const result = paginate(discussions, page, limit);
    res.json({ success: true, data: result.items, total: result.total, hasMore: result.hasMore });
  } catch (error) {
    res.json({ success: false, error: error.message });
  }
});

// 保存讨论/提问
app.post('/api/discussions', (req, res) => {
  try {
    const { content, imageUrl, userId, nickname } = req.body;
    if (!content && !imageUrl) {
      return res.status(400).json({ success: false, error: '内容或图片不能都为空' });
    }
    const discussions = loadDiscussions();
    const newDiscussion = {
      id: Date.now(),
      type: 'discussion',
      content: content || '',
      imageUrl: imageUrl || '',
      userId: userId || null,
      nickname: nickname || '匿名用户',
      replies: [],
      createdAt: new Date().toISOString()
    };
    discussions.unshift(newDiscussion);
    saveDiscussions(discussions);
    res.json({ success: true, id: newDiscussion.id });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 添加回复
app.post('/api/discussions/:id/replies', (req, res) => {
  try {
    const discussionId = Number(req.params.id);
    const { content, imageUrl } = req.body;
    if ((!content || !content.trim()) && !imageUrl) {
      return res.status(400).json({ success: false, error: '回复内容和图片不能都为空' });
    }
    const discussions = loadDiscussions();
    const discussion = discussions.find(q => q.id === discussionId);
    if (!discussion) {
      return res.status(404).json({ success: false, error: '讨论不存在' });
    }
    if (!discussion.replies) discussion.replies = [];
    const reply = {
      id: Date.now(),
      content: (content || '').trim(),
      imageUrl: imageUrl || '',
      createdAt: new Date().toISOString()
    };
    discussion.replies.push(reply);
    saveDiscussions(discussions);
    res.json({ success: true, reply: reply });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 删除讨论/提问
app.delete('/api/discussions/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    let discussions = loadDiscussions();
    const before = discussions.length;
    discussions = discussions.filter(q => q.id !== id);
    if (discussions.length === before) {
      return res.status(404).json({ success: false, error: '讨论不存在' });
    }
    saveDiscussions(discussions);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 搜索题目
app.get('/api/questions/search', (req, res) => {
  try {
    const keyword = (req.query.keyword || '').toLowerCase();
    const questions = loadAllQuestions();
    const filtered = questions.filter(q =>
      q.type !== 'discussion' &&
      ((q.ocrText || '').toLowerCase().includes(keyword) ||
      (q.chapter || '').toLowerCase().includes(keyword) ||
      (q.knowledgePoint || '').toLowerCase().includes(keyword))
    );
    const result = paginate(filtered, req.query.page, req.query.limit);
    res.json({ success: true, data: result.items, total: result.total, hasMore: result.hasMore });
  } catch (error) {
    res.json({ success: false, error: error.message });
  }
});

// 删除题目
app.delete('/api/questions/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    var deleted = false;
    ['7','8','9'].forEach(function(g) {
      var questions = loadQuestionsByGrade(g);
      var before = questions.length;
      questions = questions.filter(q => q.id !== id);
      if (questions.length < before) {
        saveQuestionsByGrade(g, questions);
        _allQuestionsCache = null;
        deleted = true;
      }
    });
    if (!deleted) return res.status(404).json({ success: false, error: '题目不存在' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 筛选题目
app.get('/api/questions/filter', (req, res) => {
  try {
    const grade = req.query.grade;
    let questions;
    if (grade && grade !== 'all') {
      questions = loadQuestionsByGrade(grade);
    } else {
      questions = loadAllQuestions().filter(q => q.type !== 'discussion');
    }
    res.json({ success: true, data: questions });
  } catch (error) {
    res.json({ success: false, error: error.message });
  }
});

// ========== 管理员API ==========

// 管理员密码验证
const ADMIN_PASSWORD = 'admin123';

// 管理员登录
app.post('/api/admin/login', (req, res) => {
  try {
    const { password } = req.body;

    if (password === ADMIN_PASSWORD) {
      const token = generateToken(Date.now(), 'admin');
      res.json({ success: true, token: token });
    } else {
      res.status(401).json({ success: false, error: '密码错误' });
    }
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 管理员退出
app.post('/api/admin/logout', (req, res) => {
  try {
    const authHeader = req.headers['authorization'];
    if (authHeader && authHeader.startsWith('Bearer ')) {
      revokeToken(authHeader.slice(7));
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 获取题库（管理员，需登录）
app.get('/api/admin/questions', authMiddleware, (req, res) => {
  if (req.tokenInfo.role !== 'admin') {
    return res.status(403).json({ success: false, error: '无权限' });
  }
  try {
    const questions = loadAllQuestions().filter(q => q.type === 'question');
    const limit = parseInt(req.query.limit) || 50;
    res.json({ success: true, data: questions.slice(0, limit) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 添加题目（管理员，需登录）
app.post('/api/admin/questions', authMiddleware, (req, res) => {
  if (req.tokenInfo.role !== 'admin') {
    return res.status(403).json({ success: false, error: '无权限' });
  }
  try {
    const { grade, semester, chapter, content, answer, analysis, imageUrl } = req.body;
    if (!grade || !semester || !chapter || !content) {
      return res.status(400).json({ success: false, error: '年级、学期、章节和题目内容不能为空' });
    }
    const questions = loadQuestionsByGrade(grade);
    const newQuestion = {
      id: Date.now(), type: 'question', grade: grade,
      semester: semester, chapter: chapter, content: content,
      answer: answer || '', analysis: analysis || '',
      imageUrl: imageUrl || '', ocrText: content,
      createdAt: new Date().toISOString()
    };
    questions.unshift(newQuestion);
    saveQuestionsByGrade(grade, questions);
    _allQuestionsCache = null;
    res.json({ success: true, id: newQuestion.id });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 删除题目（管理员，需登录）
app.delete('/api/admin/questions/:id', authMiddleware, (req, res) => {
  if (req.tokenInfo.role !== 'admin') {
    return res.status(403).json({ success: false, error: '无权限' });
  }
  try {
    const id = Number(req.params.id);
    var deleted = false;
    ['7','8','9'].forEach(function(g) {
      var questions = loadQuestionsByGrade(g);
      var before = questions.length;
      questions = questions.filter(q => q.id !== id);
      if (questions.length < before) {
        saveQuestionsByGrade(g, questions);
        _allQuestionsCache = null;
        deleted = true;
      }
    });
    if (!deleted) return res.status(404).json({ success: false, error: '题目不存在' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 获取所有题目（管理员，需登录）
app.get('/api/admin/all', authMiddleware, (req, res) => {
  if (req.tokenInfo.role !== 'admin') {
    return res.status(403).json({ success: false, error: '无权限' });
  }
  try {
    const questions = loadAllQuestions();
    res.json({ success: true, data: questions });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`📚 数学题目管理系统已启动`);
  console.log(`🌐 本机访问：http://localhost:${PORT}`);
  console.log(`🌐 局域网访问：http://192.168.20.3:${PORT}`);
});
