import React, { useState, useRef, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  X,
  RotateCcw,
  ArrowUp,
  ArrowUpRight,
  Truck,
  Coins,
  UtensilsCrossed,
  ChevronRight
} from 'lucide-react';
import { assistantApi } from '../api/client';

function getTimeGreeting() {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 11) return 'Chào buổi sáng!';
  if (hour >= 11 && hour < 14) return 'Chào buổi trưa!';
  if (hour >= 14 && hour < 18) return 'Chào buổi chiều!';
  return 'Chào buổi tối!';
}

const QUICK_ASK_CHIPS = [
  'Đặt nhiều quán cùng lúc được không?',
  'Hiện có mã giảm giá nào đang dùng được?',
  'Cách nhận 1.000 Xu đánh giá đơn?',
  'Khi nào khách có thể hủy đơn hàng?'
];

/**
 * Parser nội dung markdown nhẹ (link nội bộ, **in đậm**, `mã`) cho câu trả lời Trợ lý FoodFast
 */
function renderInlineSegments(text, keyPrefix, onNavigate) {
  const tokenRegex = /(\[[^\]]+\]\(\/(?!\/)[^)\s]*\)|\*\*[^*]+\*\*|`[^`]+`)/g;
  const parts = String(text || '').split(tokenRegex);

  return parts.map((part, idx) => {
    if (!part) return null;

    // [Label](/path) — chỉ chấp nhận đường dẫn nội bộ 1 dấu '/', chặn tuyệt đối //evil.com
    const linkMatch = part.match(/^\[([^\]]+)\]\((\/(?!\/)[^)\s]*)\)$/);
    if (linkMatch) {
      const [, label, toPath] = linkMatch;
      return (
        <Link
          key={`${keyPrefix}-lnk-${idx}`}
          to={toPath}
          onClick={onNavigate}
          className="inline-flex items-center gap-0.5 px-2 py-0.5 mx-0.5 rounded-lg bg-orange-100 dark:bg-orange-500/20 text-[#b83214] dark:text-orange-200 border border-orange-200/80 dark:border-orange-500/35 font-bold text-[12px] hover:underline align-baseline"
        >
          <span>{label}</span>
          <ChevronRight className="w-3 h-3 inline shrink-0" />
        </Link>
      );
    }

    // **bold**
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={`${keyPrefix}-b-${idx}`} className="font-bold text-gray-900 dark:text-[#f5efe5]">
          {part.slice(2, -2)}
        </strong>
      );
    }

    // `code`
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={`${keyPrefix}-c-${idx}`}
          className="px-1.5 py-0.5 mx-0.5 rounded bg-amber-100/90 dark:bg-[#2d261f] border border-amber-200/70 dark:border-amber-500/25 font-mono text-[11px] font-bold text-[#7c4d21] dark:text-amber-300"
        >
          {part.slice(1, -1)}
        </code>
      );
    }

    return <React.Fragment key={`${keyPrefix}-t-${idx}`}>{part}</React.Fragment>;
  });
}

function FormattedAssistantMessage({ text, onNavigate }) {
  const lines = String(text || '').split('\n');
  return (
    <div className="space-y-1.5 text-[13px] leading-relaxed text-gray-800 dark:text-[#ede6d8]">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={`sp-${i}`} className="h-1" />;
        const isBullet = /^[-*•]\s+/.test(trimmed);
        const content = isBullet ? trimmed.replace(/^[-*•]\s+/, '') : trimmed;
        return (
          <div key={`ln-${i}`} className={isBullet ? 'flex items-start gap-1.5 pl-1' : ''}>
            {isBullet && <span className="text-[#EE4D2D] font-bold mt-0.5 shrink-0">•</span>}
            <div className="min-w-0 flex-1 break-words">{renderInlineSegments(content, `ln-${i}`, onNavigate)}</div>
          </div>
        );
      })}
    </div>
  );
}

export default function FoodFastAssistant() {
  const location = useLocation();
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    if (isOpen && messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, loading, isOpen]);

  useEffect(() => {
    if (isOpen && inputRef.current) {
      setTimeout(() => inputRef.current?.focus(), 120);
    }
  }, [isOpen]);

  // Ẩn trợ lý trên trang /intro
  if (location.pathname === '/intro') return null;

  const handleSend = async (customText = null) => {
    const textToSend = String(customText !== null ? customText : input).trim();
    if (!textToSend || loading) return;

    const userMsg = { role: 'user', text: textToSend };
    const prevHistory = messages.slice(-8);
    setMessages((prev) => [...prev, userMsg]);
    if (customText === null) setInput('');
    setLoading(true);

    try {
      const res = await assistantApi.chat({
        message: textToSend,
        history: prevHistory,
        currentPath: location.pathname
      });

      const replyText =
        res.data?.data?.reply ||
        'Mình đã nhận được câu hỏi nhưng chưa thể phản hồi ngay. Bạn thử hỏi lại sau giây lát nhé!';

      setMessages((prev) => [...prev, { role: 'model', text: replyText }]);
    } catch (err) {
      const serverMsg = err.response?.data?.message;
      setMessages((prev) => [
        ...prev,
        {
          role: 'model',
          text:
            serverMsg ||
            'Trợ lý FoodFast đang bận hoặc kết nối tạm gián đoạn. Bạn vui lòng thử gửi lại sau ít giây nhé!',
          isError: true
        }
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleResetChat = () => {
    if (loading) return;
    setMessages([]);
    setInput('');
  };

  const handleNavigateFromChat = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 640) {
      setIsOpen(false);
    }
  };

  return (
    <>
      {/* Nút nổi Logo FOODFAST ở góc dưới bên phải */}
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          aria-label="Mở Trợ lý FoodFast"
          title="Hỏi Trợ lý FoodFast"
          className={`fixed right-4 ${
            location.pathname === '/checkout' ? 'bottom-20' : 'bottom-20'
          } sm:bottom-6 sm:right-6 z-[9990] group focus:outline-none cursor-pointer`}
        >
          <div className="relative flex items-center justify-center w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-[#fffdfa] dark:bg-[#241e19] border-2 border-[#EE4D2D]/45 dark:border-amber-400/55 ring-1 ring-[#EE4D2D]/15 dark:ring-amber-400/20 shadow-[0_8px_24px_rgba(238,77,45,0.28)] dark:shadow-[0_10px_28px_rgba(0,0,0,0.55)] group-hover:scale-105 group-active:scale-95 transition-all duration-200">
            <img
              src="/foodfast-logo.png"
              alt="FoodFast Assistant"
              className="w-11 h-11 sm:w-12 sm:h-12 object-contain rounded-full"
            />
            <span className="absolute -top-1.5 -right-1 px-1.5 py-0.5 rounded-full bg-[#EE4D2D] text-white text-[9px] font-extrabold tracking-wide shadow-sm border border-white dark:border-[#1e1a16]">
              Hỏi AI
            </span>
          </div>
        </button>
      )}

      {/* Hộp thoại Trò chuyện Trợ lý FoodFast */}
      {isOpen && (
        <div
          className="fixed right-3 bottom-20 sm:bottom-6 sm:right-6 z-[9995] w-[calc(100vw-24px)] sm:w-[400px] h-[540px] max-h-[calc(100vh-110px)] sm:max-h-[84vh] rounded-3xl bg-[#fffdfa] dark:bg-[#1b1815] border border-[rgba(43,39,33,0.16)] dark:border-[rgba(240,234,224,0.14)] shadow-[0_20px_60px_rgba(43,39,33,0.22)] dark:shadow-[0_24px_64px_rgba(0,0,0,0.65)] flex flex-col overflow-hidden animate-slide-up"
          role="dialog"
          aria-label="Trợ lý FoodFast"
        >
          {/* Header */}
          <div className="shrink-0 px-4 py-3 bg-[#fffdfa] dark:bg-[#1f1b18] border-b border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.1)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-full bg-orange-50 dark:bg-orange-950/40 border border-orange-200/70 dark:border-orange-800/50 flex items-center justify-center shrink-0 overflow-hidden p-0.5">
                <img
                  src="/foodfast-logo.png"
                  alt="FoodFast"
                  className="w-full h-full object-contain rounded-full"
                />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold text-gray-900 dark:text-[#ede6d8] truncate">
                  Trợ lý FoodFast
                </h3>
                <p className="text-[11px] text-gray-500 dark:text-stone-400 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block shrink-0" />
                  <span>Trực tuyến • Trả lời ngay</span>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleResetChat}
                disabled={loading || messages.length === 0}
                title="Bắt đầu cuộc trò chuyện mới"
                className="w-8 h-8 rounded-full bg-gray-100 dark:bg-stone-800 hover:bg-gray-200 dark:hover:bg-stone-700 text-gray-600 dark:text-stone-300 flex items-center justify-center disabled:opacity-40 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="Đóng Trợ lý FoodFast"
                className="w-8 h-8 rounded-full bg-gray-100 dark:bg-stone-800 hover:bg-gray-200 dark:hover:bg-stone-700 text-gray-600 dark:text-stone-300 flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Nội dung chính */}
          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4 bg-gradient-to-b from-orange-50/60 via-white to-amber-50/30 dark:from-[#211b17] dark:via-[#1b1815] dark:to-[#181512]">
            {messages.length === 0 ? (
              <div className="space-y-4">
                {/* Welcome Hero */}
                <div className="space-y-1.5 pt-1">
                  <p className="text-xs font-semibold text-gray-500 dark:text-stone-400">
                    {getTimeGreeting()}
                  </p>
                  <h4 className="text-[22px] font-black leading-tight text-gray-900 dark:text-[#f5efe5]">
                    Hôm nay mình ăn món gì?{' '}
                    <span className="bg-gradient-to-r from-[#EE4D2D] via-orange-500 to-amber-500 bg-clip-text text-transparent">
                      Kể em nghe!
                    </span>
                  </h4>
                  <p className="text-xs text-gray-600 dark:text-stone-400 leading-relaxed">
                    Gợi ý quán ngon, hướng dẫn đặt đơn, phí giao hàng, voucher & Xu: tất cả ngay trong chat.
                  </p>
                </div>

                {/* Card lớn 1 */}
                <button
                  type="button"
                  onClick={() =>
                    handleSend('Gợi ý giúp mình vài món ngon và quán đang mở trên FoodFast?')
                  }
                  className="w-full text-left p-4 rounded-2xl bg-gradient-to-r from-white via-orange-50/60 to-amber-50/80 dark:from-[#26201b] dark:via-[#241e19] dark:to-[#292019] border border-orange-100 dark:border-stone-700/80 shadow-xs hover:shadow-md hover:border-orange-300 dark:hover:border-orange-700/70 transition-all cursor-pointer group"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <p className="text-sm font-extrabold text-gray-900 dark:text-[#ede6d8] group-hover:text-[#EE4D2D] transition-colors">
                        Gợi ý món ngon theo nhu cầu
                      </p>
                      <p className="text-[11px] text-gray-500 dark:text-stone-400 leading-relaxed">
                        Tìm nhanh quán đang mở, món nổi bật & mã giảm giá trên FoodFast.
                      </p>
                    </div>
                    <div className="w-7 h-7 rounded-full bg-orange-100 dark:bg-orange-950/60 text-[#EE4D2D] dark:text-orange-300 flex items-center justify-center shrink-0">
                      <UtensilsCrossed className="w-3.5 h-3.5" />
                    </div>
                  </div>
                </button>

                {/* 2 Card chức năng ngang hàng */}
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      handleSend('Quy trình đặt hàng trên FoodFast cho người mới như thế nào?')
                    }
                    className="relative p-3.5 rounded-2xl bg-white dark:bg-[#231e1a] border border-gray-100 dark:border-stone-800 shadow-xs hover:border-emerald-300 dark:hover:border-emerald-700/60 hover:shadow-sm transition-all text-left cursor-pointer group"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5 text-gray-400 group-hover:text-emerald-600 absolute top-3 right-3" />
                    <div className="w-8 h-8 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mb-2">
                      <Truck className="w-4 h-4" />
                    </div>
                    <p className="text-xs font-extrabold text-gray-900 dark:text-[#ede6d8]">
                      Quy trình đặt đơn
                    </p>
                    <p className="text-[11px] text-gray-500 dark:text-stone-400 mt-0.5 leading-snug">
                      Các bước đặt, hủy & theo dõi đơn
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      handleSend(
                        'Phí giao hàng, giờ cao điểm và chiết khấu đối tác của FoodFast tính ra sao?'
                      )
                    }
                    className="relative p-3.5 rounded-2xl bg-white dark:bg-[#231e1a] border border-gray-100 dark:border-stone-800 shadow-xs hover:border-amber-300 dark:hover:border-amber-700/60 hover:shadow-sm transition-all text-left cursor-pointer group"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5 text-gray-400 group-hover:text-amber-600 absolute top-3 right-3" />
                    <div className="w-8 h-8 rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-2">
                      <Coins className="w-4 h-4" />
                    </div>
                    <p className="text-xs font-extrabold text-gray-900 dark:text-[#ede6d8]">
                      Phí ship & Chiết khấu
                    </p>
                    <p className="text-[11px] text-gray-500 dark:text-stone-400 mt-0.5 leading-snug">
                      Giá ship, cao điểm & phí sàn
                    </p>
                  </button>
                </div>

                {/* Hỏi nhanh */}
                <div className="space-y-2 pt-1">
                  <p className="text-xs font-extrabold text-gray-800 dark:text-[#ede6d8]">
                    Hỏi nhanh
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_ASK_CHIPS.map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => handleSend(chip)}
                        className="text-left text-[11px] font-semibold px-3 py-1.5 rounded-full bg-white dark:bg-[#24201b] border border-orange-200/80 dark:border-stone-700 text-gray-700 dark:text-[#ede6d8]/90 hover:border-[#EE4D2D] hover:text-[#EE4D2D] dark:hover:text-orange-300 transition-colors cursor-pointer"
                      >
                        {chip}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {messages.map((msg, idx) => {
                  const isUser = msg.role === 'user';
                  if (isUser) {
                    return (
                      <div key={`m-${idx}`} className="flex justify-end">
                        <div className="max-w-[82%] px-3.5 py-2.5 rounded-2xl rounded-br-sm bg-[#EE4D2D] text-white text-[13px] font-medium leading-relaxed shadow-xs break-words">
                          {msg.text}
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div key={`m-${idx}`} className="flex items-start gap-2">
                      <div className="w-7 h-7 rounded-full bg-white dark:bg-[#24201b] border border-orange-200/70 dark:border-stone-700 flex items-center justify-center shrink-0 overflow-hidden p-0.5 mt-0.5">
                        <img
                          src="/foodfast-logo.png"
                          alt="FoodFast"
                          className="w-full h-full object-contain rounded-full"
                        />
                      </div>
                      <div
                        className={`max-w-[84%] px-3.5 py-2.5 rounded-2xl rounded-tl-sm border shadow-2xs ${
                          msg.isError
                            ? 'bg-rose-50 dark:bg-rose-950/45 border-rose-300 dark:border-rose-700/60 text-rose-900 dark:text-rose-100'
                            : 'bg-white dark:bg-[#231e1a] border-gray-200/80 dark:border-[rgba(240,234,224,0.12)]'
                        }`}
                      >
                        <FormattedAssistantMessage
                          text={msg.text}
                          onNavigate={handleNavigateFromChat}
                        />
                      </div>
                    </div>
                  );
                })}

                {loading && (
                  <div className="flex items-start gap-2">
                    <div className="w-7 h-7 rounded-full bg-white dark:bg-[#24201b] border border-orange-200/70 dark:border-stone-700 flex items-center justify-center shrink-0 overflow-hidden p-0.5">
                      <img
                        src="/foodfast-logo.png"
                        alt="FoodFast"
                        className="w-full h-full object-contain rounded-full"
                      />
                    </div>
                    <div className="px-3.5 py-2.5 rounded-2xl rounded-tl-sm bg-white dark:bg-[#231e1a] border border-gray-100 dark:border-stone-800 text-xs text-gray-500 dark:text-stone-400 flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#EE4D2D] animate-bounce" />
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-[#EE4D2D] animate-bounce"
                        style={{ animationDelay: '120ms' }}
                      />
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-[#EE4D2D] animate-bounce"
                        style={{ animationDelay: '240ms' }}
                      />
                      <span className="ml-1">Trợ lý FoodFast đang trả lời...</span>
                    </div>
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>
            )}
          </div>

          {/* Ô nhập tin nhắn */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend();
            }}
            className="shrink-0 p-3 bg-[#fffdfa] dark:bg-[#1f1b18] border-t border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.1)] flex items-center gap-2"
          >
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Nhắn cho Trợ lý FoodFast..."
              maxLength={1000}
              className="flex-1 min-w-0 px-4 py-2.5 text-xs sm:text-sm rounded-full border border-orange-200/90 dark:border-stone-700 bg-white dark:bg-[#171411] text-gray-900 dark:text-[#ede6d8] placeholder-gray-400 dark:placeholder-stone-500 focus:outline-none focus:ring-2 focus:ring-[#EE4D2D]/25 focus:border-[#EE4D2D]"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              aria-label="Gửi tin nhắn"
              className="w-9 h-9 rounded-full bg-[#EE4D2D] hover:bg-[#d73f21] disabled:bg-gray-200 dark:disabled:bg-stone-800 disabled:text-gray-400 dark:disabled:text-stone-500 text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              <ArrowUp className="w-4 h-4 stroke-[2.5]" />
            </button>
          </form>
        </div>
      )}
    </>
  );
}
