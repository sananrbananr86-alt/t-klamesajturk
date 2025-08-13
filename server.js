const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const uuid = require('uuid');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Enable CORS
app.use(cors());
app.use(express.json());

// Gelişmiş veri yapıları
const users = new Map();
const messages = new Map();
const onlineUsers = new Map();
const contacts = new Map(); // Kullanıcı kontakları
const friendRequests = new Map(); // Arkadaşlık istekleri

// Demo kullanıcıları
const demoUsers = [
  { id: 'user1', name: 'Ahmet Yılmaz', username: 'ahmet', password: 'pass123', avatar: 'AY' },
  { id: 'user2', name: 'Ayşe Demir', username: 'ayse', password: 'pass123', avatar: 'AD' },
  { id: 'support', name: 'TıkMesaj Destek', username: 'tikmesajdestek', password: 'support123', avatar: 'TD' }
];

// Demo verilerini yükle
demoUsers.forEach(user => {
  users.set(user.id, user);
  // Her kullanıcıya destek ekibini ekle
  if (user.id !== 'support') {
    const userContacts = contacts.get(user.id) || new Map();
    userContacts.set('support', users.get('support'));
    contacts.set(user.id, userContacts);
  }
});

// WebSocket bağlantı yönetimi
wss.on('connection', (ws) => {
  console.log('Yeni WebSocket bağlantısı');

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      handleWebSocketMessage(ws, data);
    } catch (error) {
      console.error('WebSocket mesajı işlenirken hata:', error);
    }
  });

  ws.on('close', () => {
    console.log('İstemci bağlantısı kesildi');
    // Çevrimdışı durumunu güncelle
    for (const [userId, userWs] of onlineUsers.entries()) {
      if (userWs === ws) {
        onlineUsers.delete(userId);
        broadcastUserStatus(userId, false);
        break;
      }
    }
  });
});

// WebSocket mesaj işleyici
function handleWebSocketMessage(ws, data) {
  switch (data.type) {
    case 'login':
      handleLogin(ws, data);
      break;
      
    case 'sendMessage':
      handleSendMessage(ws, data);
      break;
      
    case 'typing':
      handleTyping(ws, data);
      break;
      
    case 'friendRequest':
      handleFriendRequest(ws, data);
      break;
      
    case 'acceptFriendRequest':
      handleAcceptFriendRequest(ws, data);
      break;
      
    case 'declineFriendRequest':
      handleDeclineFriendRequest(ws, data);
      break;
      
    case 'getContacts':
      handleGetContacts(ws, data);
      break;
  }
}

// Kullanıcı giriş işlemi
function handleLogin(ws, data) {
  const user = authenticateUser(data.username, data.password);
  if (user) {
    onlineUsers.set(user.id, ws);
    ws.userId = user.id;
    
    // Kullanıcı kontaklarını yükle
    const userContacts = contacts.get(user.id) || new Map();
    
    send(ws, { 
      type: 'loginSuccess', 
      user,
      contacts: Array.from(userContacts.values()),
      friendRequests: Array.from(friendRequests.get(user.id) || [])
    });
    
    broadcastUserStatus(user.id, true);
    
    // Bekleyen mesajları gönder
    if (messages.has(user.id)) {
      messages.get(user.id).forEach(msg => {
        send(ws, { type: 'newMessage', message: msg });
      });
      messages.delete(user.id);
    }
  } else {
    send(ws, { type: 'loginError', message: 'Geçersiz kullanıcı adı veya şifre' });
  }
}

// Mesaj gönderme işlemi
function handleSendMessage(ws, data) {
  const { senderId, receiverId, text } = data;
  const message = {
    id: uuid.v4(),
    senderId,
    receiverId,
    text,
    timestamp: new Date().toISOString()
  };
  
  // Mesajı kaydet
  if (!messages.has(receiverId)) {
    messages.set(receiverId, []);
  }
  messages.get(receiverId).push(message);
  
  // Alıcı çevrimiçiyse mesajı gönder
  if (onlineUsers.has(receiverId)) {
    send(onlineUsers.get(receiverId), { type: 'newMessage', message });
  }
  
  // Göndericiye onay gönder
  send(ws, { type: 'messageSent', message });
}

// Yazıyor durumu işleme
function handleTyping(ws, data) {
  const { chatId, userId, isTyping } = data;
  broadcastTyping(chatId, userId, isTyping);
}

// Arkadaşlık isteği gönderme
function handleFriendRequest(ws, data) {
  const { fromUserId, toUsername } = data;
  const fromUser = users.get(fromUserId);
  let toUser = null;
  
  // Alıcıyı bul
  for (const user of users.values()) {
    if (user.username === toUsername) {
      toUser = user;
      break;
    }
  }
  
  if (!toUser) {
    return send(ws, { type: 'friendRequestError', message: 'Kullanıcı bulunamadı' });
  }
  
  if (fromUserId === toUser.id) {
    return send(ws, { type: 'friendRequestError', message: 'Kendinize istek gönderemezsiniz' });
  }
  
  // Kontrol: zaten arkadaş mı?
  const userContacts = contacts.get(fromUserId) || new Map();
  if (userContacts.has(toUser.id)) {
    return send(ws, { type: 'friendRequestError', message: 'Bu kullanıcı zaten arkadaşınız' });
  }
  
  // İstek oluştur
  const requestId = uuid.v4();
  const request = {
    id: requestId,
    fromUserId: fromUser.id,
    toUserId: toUser.id,
    fromUser: {
      id: fromUser.id,
      name: fromUser.name,
      username: fromUser.username,
      avatar: fromUser.avatar
    },
    timestamp: new Date().toISOString(),
    status: 'pending'
  };
  
  // İsteği kaydet
  if (!friendRequests.has(toUser.id)) {
    friendRequests.set(toUser.id, new Map());
  }
  friendRequests.get(toUser.id).set(requestId, request);
  
  // Alıcı çevrimiçiyse isteği gönder
  if (onlineUsers.has(toUser.id)) {
    send(onlineUsers.get(toUser.id), { 
      type: 'friendRequest', 
      request 
    });
  }
  
  // Göndericiye onay gönder
  send(ws, { type: 'friendRequestSent', request });
}

// Arkadaşlık isteğini kabul etme
function handleAcceptFriendRequest(ws, data) {
  const { requestId, userId } = data;
  
  // İsteği bul
  const userRequests = friendRequests.get(userId);
  if (!userRequests || !userRequests.has(requestId)) {
    return send(ws, { type: 'friendRequestError', message: 'İstek bulunamadı' });
  }
  
  const request = userRequests.get(requestId);
  
  // Kontakları ekle
  const fromUser = users.get(request.fromUserId);
  const toUser = users.get(userId);
  
  // Göndericiye kontak ekle
  let senderContacts = contacts.get(request.fromUserId) || new Map();
  senderContacts.set(toUser.id, {
    id: toUser.id,
    name: toUser.name,
    username: toUser.username,
    avatar: toUser.avatar
  });
  contacts.set(request.fromUserId, senderContacts);
  
  // Alıcıya kontak ekle
  let receiverContacts = contacts.get(userId) || new Map();
  receiverContacts.set(fromUser.id, {
    id: fromUser.id,
    name: fromUser.name,
    username: fromUser.username,
    avatar: fromUser.avatar
  });
  contacts.set(userId, receiverContacts);
  
  // İsteği sil
  userRequests.delete(requestId);
  
  // Sohbet ID'si oluştur (her iki kullanıcı için aynı olacak şekilde)
  const chatId = `private_${fromUser.id}_${toUser.id}`;
  
  // Kullanıcılara bildirim gönder
  send(ws, { 
    type: 'friendRequestAccepted', 
    request,
    chatId,
    contact: fromUser
  });
  
  // Diğer kullanıcı çevrimiçiyse ona da bildirim gönder
  if (onlineUsers.has(request.fromUserId)) {
    send(onlineUsers.get(request.fromUserId), {
      type: 'friendRequestAccepted',
      request,
      chatId,
      contact: toUser
    });
  }
}

// Arkadaşlık isteğini reddetme
function handleDeclineFriendRequest(ws, data) {
  const { requestId, userId } = data;
  
  const userRequests = friendRequests.get(userId);
  if (!userRequests || !userRequests.has(requestId)) {
    return send(ws, { type: 'friendRequestError', message: 'İstek bulunamadı' });
  }
  
  const request = userRequests.get(requestId);
  userRequests.delete(requestId);
  
  send(ws, { type: 'friendRequestDeclined', request });
  
  // Diğer kullanıcı çevrimiçiyse ona da bildirim gönder
  if (onlineUsers.has(request.fromUserId)) {
    send(onlineUsers.get(request.fromUserId), {
      type: 'friendRequestDeclined',
      request
    });
  }
}

// Kontakları getirme
function handleGetContacts(ws, data) {
  const { userId } = data;
  const userContacts = contacts.get(userId) || new Map();
  send(ws, { 
    type: 'contactsList', 
    contacts: Array.from(userContacts.values())
  });
}

// Kullanıcı durumunu yayınla
function broadcastUserStatus(userId, isOnline) {
  const statusMessage = {
    type: 'userStatus',
    userId,
    isOnline
  };
  
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify(statusMessage));
    }
  });
}

// Yazıyor durumunu yayınla
function broadcastTyping(chatId, userId, isTyping) {
  const typingMessage = {
    type: 'typing',
    chatId,
    userId,
    isTyping
  };
  
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN && client.userId !== userId) {
      client.send(JSON.stringify(typingMessage));
    }
  });
}

// Mesaj gönderme yardımcı fonksiyonu
function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

// Kullanıcı doğrulama
function authenticateUser(username, password) {
  for (const user of users.values()) {
    if (user.username === username && user.password === password) {
      return user;
    }
  }
  return null;
}

// REST API endpoint'leri
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  const user = authenticateUser(username, password);
  
  if (user) {
    res.json({ 
      success: true, 
      user,
      contacts: Array.from(contacts.get(user.id)?.values() || []),
      friendRequests: Array.from(friendRequests.get(user.id)?.values() || [])
    });
  } else {
    res.status(401).json({ success: false, error: 'Geçersiz kullanıcı adı veya şifre' });
  }
});

app.post('/api/register', (req, res) => {
  const { name, username, password } = req.body;
  
  // Kullanıcı adı kontrolü
  for (const user of users.values()) {
    if (user.username === username) {
      return res.status(400).json({ error: 'Bu kullanıcı adı zaten alınmış' });
    }
  }
  
  const newUser = {
    id: uuid.v4(),
    name,
    username,
    password,
    avatar: name.split(' ').map(n => n[0]).join('').toUpperCase()
  };
  
  users.set(newUser.id, newUser);
  
  // Yeni kullanıcıya destek ekibini ekle
  const userContacts = new Map();
  userContacts.set('support', users.get('support'));
  contacts.set(newUser.id, userContacts);
  
  res.json({ success: true, user: newUser });
});

app.get('/api/messages/:userId', (req, res) => {
  const { userId } = req.params;
  const userMessages = messages.get(userId) || [];
  res.json(userMessages);
});

app.get('/api/contacts/:userId', (req, res) => {
  const { userId } = req.params;
  const userContacts = contacts.get(userId) || new Map();
  res.json(Array.from(userContacts.values()));
});

// Üretim ortamı için statik dosyalar
if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.join(__dirname, 'public')));
  
  app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });
}

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Sunucu ${PORT} portunda çalışıyor`);
});