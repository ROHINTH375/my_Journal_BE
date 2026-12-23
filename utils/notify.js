const Notification = require('../models/Notification');
const Editor = require('../models/Editor');

// Persists a Notification and, if a socket.io server is available (passed
// as req.app.get('io')), pushes it live to that recipient's room. Persisting
// first means the bell/dropdown still works from a fresh page load even if
// the recipient wasn't connected when the event fired.
async function notify({ io, recipientType, recipient, type, title, body = '', link = '' }) {
  const doc = await Notification.create({ recipientType, recipient, type, title, body, link });
  if (io) {
    const room = `${recipientType.toLowerCase()}:${recipient}`;
    io.to(room).emit('notification:new', doc);
  }
  return doc;
}

async function notifyEditors({ io, editorId, type, title, body = '', link = '' }) {
  if (editorId) {
    return [await notify({ io, recipientType: 'Editor', recipient: editorId, type, title, body, link })];
  }
  const editors = await Editor.find().select('_id');
  return Promise.all(
    editors.map((ed) => notify({ io, recipientType: 'Editor', recipient: ed._id, type, title, body, link }))
  );
}

module.exports = { notify, notifyEditors };
