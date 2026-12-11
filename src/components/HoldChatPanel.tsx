import React, { FormEvent, useEffect, useRef, useState } from 'react';
import {
  collection,
  doc,
  increment,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { X, Send, MessageCircle, AlertCircle } from 'lucide-react';
import { format } from 'date-fns';
import { db } from '../lib/firebase';
import { formatUserError, logFirestoreError, OperationType } from '../lib/utils';
import { HoldDoc, toDateSafe } from '../types/schema';

interface HoldChatMessage {
  id: string;
  sender_uid: string;
  text: string;
  created_at: Timestamp | null;
}

interface HoldChatPanelProps {
  hold: HoldDoc;
  currentUserId: string;
  partnerName: string;
  onClose: () => void;
  senderNames?: Record<string, string>;
}

export const HoldChatPanel: React.FC<HoldChatPanelProps> = ({
  hold,
  currentUserId,
  partnerName,
  onClose,
  senderNames,
}) => {
  const [messages, setMessages] = useState<HoldChatMessage[]>([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const messagesContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const messagesQuery = query(
      collection(db, 'holds', hold.id, 'messages'),
      orderBy('created_at', 'asc')
    );

    return onSnapshot(
      messagesQuery,
      (snapshot) => {
        setMessages(snapshot.docs.map((messageDoc) => ({
          id: messageDoc.id,
          ...(messageDoc.data() as Omit<HoldChatMessage, 'id'>),
        })));
        setLoading(false);
      },
      (err) => {
        logFirestoreError(err, OperationType.LIST, `holds/${hold.id}/messages`);
        setError(formatUserError(err, 'Không thể tải tin nhắn của lịch hẹn.'));
        setLoading(false);
      }
    );
  }, [hold.id]);

  useEffect(() => {
    const container = messagesContainerRef.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [messages]);

  useEffect(() => {
    const unreadField =
      currentUserId === hold.requester_id ? 'unread_by_requester' : 'unread_by_seller';
    const unreadCount =
      unreadField === 'unread_by_requester'
        ? hold.unread_by_requester
        : hold.unread_by_seller;
    const hasLegacyUnread =
      unreadCount === undefined &&
      Boolean(hold.last_chat_message_id) &&
      hold.last_chat_message_sender_uid !== currentUserId;
    if (!unreadCount && !hasLegacyUnread) return;

    updateDoc(doc(db, 'holds', hold.id), { [unreadField]: 0 }).catch((err) => {
      logFirestoreError(err, OperationType.WRITE, `holds/${hold.id}`);
      setError(formatUserError(err, 'Không thể đánh dấu tin nhắn đã đọc.'));
    });
  }, [
    currentUserId,
    hold.id,
    hold.last_chat_message_id,
    hold.last_chat_message_sender_uid,
    hold.requester_id,
    hold.unread_by_requester,
    hold.unread_by_seller,
  ]);

  const handleSend = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    setError('');
    setSending(true);
    try {
      const holdRef = doc(db, 'holds', hold.id);
      const messageRef = doc(collection(db, 'holds', hold.id, 'messages'));
      const recipientUid = currentUserId === hold.requester_id ? hold.seller_id : hold.requester_id;
      const notificationRef = doc(db, 'users', recipientUid, 'notifications', messageRef.id);
      const batch = writeBatch(db);
      batch.set(messageRef, {
        sender_uid: currentUserId,
        text: trimmed,
        created_at: serverTimestamp(),
      });
      batch.set(notificationRef, {
        type: 'transaction_message',
        title: `Tin nhắn mới về "${hold.item_title}"`,
        message: trimmed.slice(0, 500),
        actor_uid: currentUserId,
        resource_id: hold.id,
        created_at: serverTimestamp(),
        is_read: false,
      });
      batch.update(holdRef, {
        last_chat_message_id: messageRef.id,
        last_chat_message_sender_uid: currentUserId,
        last_chat_message_at: serverTimestamp(),
        [currentUserId === hold.requester_id ? 'unread_by_seller' : 'unread_by_requester']:
          increment(1),
        updated_at: serverTimestamp(),
      });
      await batch.commit();
      setText('');
    } catch (err: unknown) {
      logFirestoreError(err, OperationType.WRITE, `holds/${hold.id}/messages`);
      setError(formatUserError(err, 'Không thể gửi tin nhắn.'));
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      aria-label={`Chat với ${partnerName}`}
      className="flex-1 min-w-0 h-full min-h-0 bg-white flex flex-col overflow-hidden"
    >
        <header className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-black text-slate-900 flex items-center gap-2">
              <MessageCircle size={18} className="text-blue-600 shrink-0" />
              <span className="truncate">{partnerName}</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1 truncate">{hold.item_title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Quay lại"
          >
            <X size={18} />
          </button>
        </header>

        <div ref={messagesContainerRef} className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/70">
          {loading ? (
            <p className="text-center text-sm text-slate-400 py-8">Đang tải tin nhắn...</p>
          ) : messages.length === 0 ? (
            <p className="text-center text-sm text-slate-400 py-8">
              Chưa có tin nhắn. Hãy trao đổi để thống nhất lịch hẹn nhé.
            </p>
          ) : (
            messages.map((message) => {
              const isMine = message.sender_uid === currentUserId;
              return (
                <div key={message.id} className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 ${
                      isMine
                        ? 'bg-blue-600 text-white rounded-br-md'
                        : 'bg-white border border-slate-200 text-slate-800 rounded-bl-md'
                    }`}
                  >
                    <p className={`text-[10px] font-bold mb-1 ${isMine ? 'text-blue-100' : 'text-slate-500'}`}>
                      {isMine ? 'Bạn' : senderNames?.[message.sender_uid] || partnerName}
                    </p>
                    <p className="text-sm whitespace-pre-wrap break-words">{message.text}</p>
                    {message.created_at !== null && (
                      <p className={`text-[10px] mt-1 text-right ${isMine ? 'text-blue-100' : 'text-slate-400'}`}>
                        {format(toDateSafe(message.created_at), 'HH:mm')}
                      </p>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {error && (
          <div className="mx-4 mt-3 p-3 rounded-xl bg-red-50 text-red-700 text-xs flex items-start gap-2">
            <AlertCircle size={15} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {hold.hold_status !== 'active' ? (
          <p className="px-4 py-2.5 border-t border-slate-100 text-center text-xs text-slate-500">
            Lịch hẹn đã kết thúc · Bạn chỉ có thể xem lại tin nhắn.
          </p>
        ) : (
          <form onSubmit={handleSend} className="px-5 pt-3 pb-2 border-t border-slate-100 flex items-end gap-2">
            <textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              maxLength={1000}
              rows={1}
              placeholder="Nhắn tin về lịch hẹn..."
              aria-label="Nội dung tin nhắn"
              className="flex-1 resize-none px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-sm outline-none focus:border-blue-400"
            />
            <button
              type="submit"
              disabled={sending || !text.trim()}
              className="p-3 rounded-2xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
              aria-label="Gửi tin nhắn"
            >
              <Send size={17} />
            </button>
          </form>
        )}
    </section>
  );
};
