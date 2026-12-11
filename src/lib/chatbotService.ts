import Fuse from 'fuse.js';
import { SupportEscalationReason } from '../types/schema';

export interface BotIntent {
  id: string;
  patterns: string[];
  answer: string;
  quickReplies?: string[];
}

export interface BotReplyResult {
  handled: boolean;
  intentId: string | null;
  escalationReason?: SupportEscalationReason;
  answer: string;
  quickReplies?: string[];
}

export const DEFAULT_STUDENT_QUICK_REPLIES = [
  'Cách đăng đồ',
  'Cách xin/đổi đồ',
  'Đăng nhập email trường',
  'Phí giao dịch',
];

const GRATITUDE_REPLY = 'Cảm ơn bạn đã tin dùng hệ thống của chúng tôi!';

export const BOT_INTENTS: BotIntent[] = [
  {
    id: 'greeting',
    patterns: ['xin chao', 'hello', 'hi', 'chao ban', 'ho tro', 'tro ly'],
    answer:
      'Chào bạn! Mình là trợ lý tự động của UniExchange (phạm vi hỗ trợ Sinh viên). Bạn cần hướng dẫn về vấn đề gì?',
    quickReplies: DEFAULT_STUDENT_QUICK_REPLIES,
  },
  {
    id: 'post_item',
    patterns: [
      'dang bai',
      'dang do',
      'dang ban',
      'dang sach',
      'ban do',
      'ban sach',
      'tang do',
      'up bai',
      'chia se do',
      'cach dang do',
      'quy dinh dang anh',
    ],
    answer:
      'Để đăng món đồ muốn trao đổi hoặc tặng: Bấm nút "Đăng tin mới" ở góc trên -> Tải ảnh thực tế rõ nét -> Chọn môn học, tình trạng & hình thức (Tặng 0đ hoặc Giá tượng trưng) -> Bấm Đăng. Bài sẽ hiển thị sau khi Admin/Manager kiểm duyệt.',
    quickReplies: ['Quy định đăng ảnh', 'Cách giữ chỗ món đồ'],
  },
  {
    id: 'request_hold',
    patterns: [
      'doi do',
      'doi sach',
      'giu cho',
      'nhan do',
      'xin do',
      'xin sach',
      'mua do',
      'mua sach',
      'dat gach',
      'cach xin/doi do',
      'cach giu cho mon do',
      'huy giu cho',
    ],
    answer:
      'Khi thấy món đồ phù hợp trên Sàn trao đổi, bạn bấm vào chi tiết -> chọn "Giữ chỗ (24–48h)" kèm điểm hẹn an toàn trong trường (tối đa giữ 3 món cùng lúc). Nếu đổi ý, hãy vào "Lịch hẹn & Giao dịch" để hủy giữ chỗ sớm tránh bị trừ điểm tín nhiệm.',
    quickReplies: ['Hẹn giao đồ ở đâu an toàn?', 'Điểm tín nhiệm tính sao?'],
  },
  {
    id: 'auth_edu',
    patterns: [
      'dang nhap',
      'email sinh vien',
      'edu.vn',
      'tai khoan',
      'xac thuc',
      'dang nhap email truong',
    ],
    answer:
      'UniExchange ưu tiên xác thực bằng email sinh viên (*.edu.vn), tài khoản Google hoặc số điện thoại để đảm bảo cộng đồng trao đổi an toàn nội bộ sinh viên. Tài khoản sinh viên chỉ xem và thao tác với bài đăng, lịch hẹn và phòng hỗ trợ của chính mình.',
    quickReplies: DEFAULT_STUDENT_QUICK_REPLIES,
  },
  {
    id: 'fee_safety',
    patterns: [
      'mat phi',
      'mien phi',
      'phi giao dich',
      'an toan',
      'giao o dau',
      'dia diem hen',
      'hen giao do o dau',
    ],
    answer:
      'Sàn hoàn toàn miễn phí trung gian cho sinh viên (chỉ trả tiền trực tiếp cho chủ đồ nếu món đó không phải đồ 0đ). Khi giao nhận, hãy hẹn tại các điểm công khai có camera trong trường (Thư viện Tầng 2, Sảnh Nhà A, Căn tin...) và kiểm tra đồ trước khi xác nhận hoàn tất.',
    quickReplies: ['Xác nhận nhận đồ thế nào?', 'Cách giữ chỗ món đồ'],
  },
  {
    id: 'trust_score',
    patterns: [
      'diem tin nhiem',
      'trust score',
      'uy tin',
      'bi tru diem',
      'bi khoa giu cho',
    ],
    answer:
      'Mỗi sinh viên khởi tạo với 100 điểm tín nhiệm (tối đa 200). Hoàn tất giao dịch được +5 điểm; hủy giữ chỗ muộn hoặc để quá hạn 24–48h bị trừ điểm; bùng hẹn (No-show) bị trừ nặng. Nếu điểm xuống dưới 50, quyền giữ chỗ sẽ tạm khóa.',
    quickReplies: ['Cách giữ chỗ món đồ', 'Gặp Ban Hỗ Trợ'],
  },
  {
    id: 'handover_confirm',
    patterns: [
      'xac nhan nhan do',
      'ban giao',
      'hoan tat giao dich',
      'lich hen',
      'ma pin',
    ],
    answer:
      'Tại điểm hẹn, hai bên kiểm tra trực tiếp tình trạng sách/thiết bị. Sau đó vào mục "Lịch hẹn & Giao dịch" để xác nhận đã nhận/giao đồ và hoàn tất giao dịch để được cộng điểm tín nhiệm.',
    quickReplies: ['Điểm tín nhiệm tính sao?', 'Hẹn giao đồ ở đâu an toàn?'],
  },
];

// Từ khóa yêu cầu quyền hạn hoặc xử lý ngoài phạm vi Sinh viên -> chuyển thẳng sang Admin/Manager
const RESTRICTED_PATTERNS = [
  'duyet bai',
  'tu choi bai',
  'xoa tai khoan',
  'khoa tai khoan',
  'mo khoa tai khoan',
  'cap quyen',
  'len admin',
  'len manager',
  'sua diem tin nhiem',
  'tang diem',
  'cong diem',
  'xem du lieu nguoi khac',
  'khieu nai',
  'tranh chap',
  'to cao',
  'bung hen',
];

// Từ khóa chủ động yêu cầu nói chuyện với Admin/Manager
const HUMAN_HANDOFF_PATTERNS = [
  'gap admin',
  'gap manager',
  'nhan vien ho tro',
  'nguoi that',
  'tu van vien',
  'ho tro truc tiep',
  'can nguoi ho tro',
  'admin oi',
];

const GRATITUDE_WORDS = new Set([
  'a',
  'ad',
  'admin',
  'ban',
  'cam',
  'da',
  'duoc',
  'em',
  'nha',
  'nhe',
  'nhieu',
  'nhiu',
  'oke',
  'ok',
  'on',
  'rat',
  'roi',
  'so',
  'shop',
  'thank',
  'thanks',
  'thx',
  'tks',
  'vang',
  'you',
  'lot',
  'much',
]);

const GRATITUDE_MARKERS = new Set(['cam', 'da', 'on', 'thank', 'thanks', 'thx', 'tks', 'vang']);

function isGratitudeMessage(message: string): boolean {
  const words = removeAccents(message)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  return (
    words.length > 0 &&
    words.some((word) => GRATITUDE_MARKERS.has(word)) &&
    words.every((word) => GRATITUDE_WORDS.has(word))
  );
}

/**
 * Chuẩn hóa chuỗi bỏ dấu tiếng Việt để tăng độ chính xác khi so khớp.
 */
export const removeAccents = (str: string): string => {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
};

const normalizedIntents = BOT_INTENTS.map((intent) => ({
  ...intent,
  normalizedPatterns: intent.patterns.map(removeAccents),
}));

const fuse = new Fuse(normalizedIntents, {
  keys: ['normalizedPatterns'],
  ignoreLocation: true,
  threshold: 0.4,
  includeScore: true,
});

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchKeywordList(cleanInput: string, keywords: string[]): boolean {
  return keywords.some((kw) => {
    const norm = removeAccents(kw);
    if (norm.length < 4) {
      return new RegExp(`(^|\\s)${escapeRegExp(norm)}($|\\s)`).test(cleanInput);
    }
    return cleanInput.includes(norm);
  });
}

function findDirectIntentMatch(cleanInput: string): BotIntent | null {
  let bestIntent: BotIntent | null = null;
  let bestLength = 0;

  for (const intent of normalizedIntents) {
    for (const pattern of intent.normalizedPatterns) {
      const matched =
        pattern.length < 4
          ? new RegExp(`(^|\\s)${escapeRegExp(pattern)}($|\\s)`).test(cleanInput)
          : cleanInput.includes(pattern);

      if (matched && pattern.length > bestLength) {
        bestLength = pattern.length;
        bestIntent = intent;
      }
    }
  }

  return bestIntent;
}

/**
 * Phân tích tin nhắn sinh viên theo phân quyền:
 * 1) Chặn thao tác ngoài quyền Sinh viên -> chuyển Admin/Manager.
 * 2) Nhận yêu cầu gặp người hỗ trợ -> chuyển Admin/Manager.
 * 3) Khớp câu hỏi trong form mẫu -> Bot tự động trả lời.
 * 4) Câu hỏi lạ ngoài mẫu -> tách riêng sang hàng đợi Cần hỗ trợ.
 */
export const getBotReply = (userMessage: string): BotReplyResult => {
  const cleanInput = removeAccents(userMessage);
  if (!cleanInput) {
    return {
      handled: true,
      intentId: null,
      answer: 'Bạn hãy nhập nội dung câu hỏi nhé!',
      quickReplies: DEFAULT_STUDENT_QUICK_REPLIES,
    };
  }

  if (isGratitudeMessage(userMessage)) {
    return {
      handled: true,
      intentId: 'gratitude',
      answer: GRATITUDE_REPLY,
    };
  }

  if (matchKeywordList(cleanInput, RESTRICTED_PATTERNS)) {
    return {
      handled: false,
      intentId: null,
      escalationReason: 'restricted_scope',
      answer:
        'Trợ lý tự động chỉ hỗ trợ hướng dẫn các thao tác thuộc quyền Sinh viên (đăng tin, giữ chỗ, lịch hẹn, tài khoản cá nhân) và không có quyền kiểm duyệt bài đăng, can thiệp điểm tín nhiệm hay xử lý khiếu nại/tranh chấp. Yêu cầu của bạn đã được chuyển sang mục "Cần hỗ trợ" để bộ phận hỗ trợ trực tiếp kiểm tra và phản hồi.',
      quickReplies: DEFAULT_STUDENT_QUICK_REPLIES,
    };
  }

  if (matchKeywordList(cleanInput, HUMAN_HANDOFF_PATTERNS)) {
    return {
      handled: false,
      intentId: null,
      escalationReason: 'human_requested',
      answer:
        'Mình đã chuyển hội thoại của bạn tới Ban Hỗ Trợ. Quản trị viên sẽ xem nội dung và phản hồi trực tiếp cho bạn tại đây trong thời gian sớm nhất.',
      quickReplies: DEFAULT_STUDENT_QUICK_REPLIES,
    };
  }

  const directMatch = findDirectIntentMatch(cleanInput);
  if (directMatch) {
    return {
      handled: true,
      intentId: directMatch.id,
      answer: directMatch.answer,
      quickReplies: directMatch.quickReplies,
    };
  }

  const words = cleanInput.split(/\s+/).filter(Boolean);
  const results = fuse.search(cleanInput);
  if (
    results.length > 0 &&
    results[0].score !== undefined &&
    results[0].score <= (words.length <= 4 ? 0.42 : 0.32)
  ) {
    const matched = results[0].item;
    return {
      handled: true,
      intentId: matched.id,
      answer: matched.answer,
      quickReplies: matched.quickReplies,
    };
  }

  // Kiểm tra các cụm 2-3 từ trong câu dài để hỗ trợ gõ sai chính tả nhẹ trong câu dài
  if (words.length >= 3) {
    let bestPhraseMatch: { intent: BotIntent; score: number } | null = null;
    for (const size of [2, 3]) {
      for (let i = 0; i <= words.length - size; i++) {
        const phrase = words.slice(i, i + size).join(' ');
        if (phrase.length < 6) continue;
        const phraseRes = fuse.search(phrase);
        if (
          phraseRes.length > 0 &&
          phraseRes[0].score !== undefined &&
          phraseRes[0].score <= 0.25
        ) {
          if (!bestPhraseMatch || phraseRes[0].score < bestPhraseMatch.score) {
            bestPhraseMatch = { intent: phraseRes[0].item, score: phraseRes[0].score };
          }
        }
      }
    }
    if (bestPhraseMatch) {
      return {
        handled: true,
        intentId: bestPhraseMatch.intent.id,
        answer: bestPhraseMatch.intent.answer,
        quickReplies: bestPhraseMatch.intent.quickReplies,
      };
    }
  }

  return {
    handled: false,
    intentId: null,
    escalationReason: 'unmatched',
    answer:
      'Câu hỏi này nằm ngoài phạm vi trả lời tự động của Bot. Mình đã đánh dấu hội thoại sang mục "Cần hỗ trợ" để bộ phận hỗ trợ giải đáp trực tiếp cho bạn nhé!',
    quickReplies: DEFAULT_STUDENT_QUICK_REPLIES,
  };
};
