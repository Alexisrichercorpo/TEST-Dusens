/**
 * Backend — Widget Chat ↔ Google Chat
 * Déployez ce fichier sur Railway.app (gratuit)
 *
 * Variables d'environnement à configurer sur Railway :
 *   GOOGLE_CHAT_WEBHOOK  — URL du webhook entrant de votre espace Google Chat
 *   GOOGLE_CHAT_TOKEN    — Token de vérification (vous le choisissez librement)
 *   PORT                 — (Railway le définit automatiquement)
 */

const express  = require('express');
const cors     = require('cors');
const { v4: uuidv4 } = require('uuid');

const app  = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ──────────────────────────────────────────────
app.use(cors({ origin: '*' })); // Remplacez '*' par votre domaine en prod
app.use(express.json());

// ── Stockage en mémoire (sessions + messages de réponse) ────
// Pour une prod sérieuse, remplacez par Redis ou une DB
const sessions = new Map();   // sessionId → { visitorName, createdAt }
const replies  = new Map();   // sessionId → [{ id, text, ts }]

// ══════════════════════════════════════════════════════════
// 1. Créer une session visiteur
//    POST /session
//    → { sessionId }
// ══════════════════════════════════════════════════════════
app.post('/session', (req, res) => {
  const sessionId = uuidv4();
  sessions.set(sessionId, { createdAt: Date.now() });
  replies.set(sessionId, []);
  console.log(`[session] Nouvelle session : ${sessionId}`);
  res.json({ sessionId });
});

// ══════════════════════════════════════════════════════════
// 2. Recevoir un message du visiteur → Google Chat
//    POST /message
//    Body : { sessionId, text, visitorName }
// ══════════════════════════════════════════════════════════
app.post('/message', async (req, res) => {
  const { sessionId, text, visitorName = 'Visiteur' } = req.body;

  if (!sessionId || !text) {
    return res.status(400).json({ error: 'sessionId et text requis' });
  }

  if (!sessions.has(sessionId)) {
    sessions.set(sessionId, { createdAt: Date.now() });
    replies.set(sessionId, []);
  }

  const webhook = process.env.GOOGLE_CHAT_WEBHOOK;
  if (!webhook) {
    console.error('GOOGLE_CHAT_WEBHOOK non défini !');
    return res.status(500).json({ error: 'Webhook non configuré' });
  }

  // Message enrichi envoyé dans Google Chat
  const gcPayload = {
    cards: [{
      header: {
        title: `💬 Message de ${visitorName}`,
        subtitle: `Session : ${sessionId.slice(0, 8)}...`,
        imageUrl: 'https://www.gstatic.com/images/branding/googleg/1x/googleg_standard_color_128dp.png'
      },
      sections: [{
        widgets: [
          {
            textParagraph: { text: `<b>${gcEscape(text)}</b>` }
          },
          {
            keyValue: {
              topLabel: 'Heure',
              content: new Date().toLocaleTimeString('fr-FR')
            }
          },
          {
            keyValue: {
              topLabel: 'Pour répondre',
              content: `POST /reply avec sessionId = ${sessionId.slice(0, 8)}...`,
              contentMultiline: true
            }
          }
        ]
      }]
    }]
  };

  try {
    const gcRes = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(gcPayload)
    });

    if (!gcRes.ok) {
      const err = await gcRes.text();
      console.error('[webhook] Erreur Google Chat :', err);
      return res.status(502).json({ error: 'Erreur envoi Google Chat' });
    }

    console.log(`[message] ${visitorName} (${sessionId.slice(0,8)}) : ${text}`);
    res.json({ ok: true });

  } catch (e) {
    console.error('[message] fetch error :', e);
    res.status(500).json({ error: 'Erreur réseau' });
  }
});

// ══════════════════════════════════════════════════════════
// 3. Récupérer les réponses pour une session (polling)
//    GET /replies?sessionId=xxx&after=msgId
//    → { messages: [{ id, text, ts }] }
// ══════════════════════════════════════════════════════════
app.get('/replies', (req, res) => {
  const { sessionId, after } = req.query;

  if (!sessionId) return res.status(400).json({ error: 'sessionId requis' });

  const all = replies.get(sessionId) || [];

  let msgs = all;
  if (after) {
    const idx = all.findIndex(m => m.id === after);
    msgs = idx >= 0 ? all.slice(idx + 1) : all;
  }

  res.json({ messages: msgs });
});

// ══════════════════════════════════════════════════════════
// 4. Recevoir une réponse depuis Google Chat (bot entrant)
//    POST /reply
//    Body : { token, sessionId, text }
//
//    Appelez cet endpoint depuis votre bot Google Chat
//    ou via un workflow Make/Zapier quand vous répondez.
// ══════════════════════════════════════════════════════════
app.post('/reply', (req, res) => {
  const { token, sessionId, text } = req.body;

  // Vérification du token
  const expectedToken = process.env.GOOGLE_CHAT_TOKEN;
  if (expectedToken && token !== expectedToken) {
    return res.status(401).json({ error: 'Token invalide' });
  }

  if (!sessionId || !text) {
    return res.status(400).json({ error: 'sessionId et text requis' });
  }

  if (!replies.has(sessionId)) {
    replies.set(sessionId, []);
  }

  const msg = { id: uuidv4(), text, ts: Date.now() };
  replies.get(sessionId).push(msg);

  console.log(`[reply] Réponse pour ${sessionId.slice(0,8)} : ${text}`);
  res.json({ ok: true, messageId: msg.id });
});

// ── Santé ───────────────────────────────────────────────────
app.get('/health', (_, res) => res.json({ status: 'ok', sessions: sessions.size }));

// ── Nettoyage des vieilles sessions (toutes les heures) ─────
setInterval(() => {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000; // 24h
  for (const [id, s] of sessions) {
    if (s.createdAt < cutoff) {
      sessions.delete(id);
      replies.delete(id);
    }
  }
}, 60 * 60 * 1000);

app.listen(PORT, () => {
  console.log(`✅ Serveur démarré sur le port ${PORT}`);
  console.log(`   Webhook GChat : ${process.env.GOOGLE_CHAT_WEBHOOK ? '✓ configuré' : '⚠️  manquant'}`);
  console.log(`   Token sécurité : ${process.env.GOOGLE_CHAT_TOKEN ? '✓ configuré' : '⚠️  manquant'}`);
});

// ── Helpers ─────────────────────────────────────────────────
function gcEscape(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
