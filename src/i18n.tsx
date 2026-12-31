import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { EN } from './locales-en';
import { EN_A } from './locales-en-a';
import { EN_B } from './locales-en-b';
import { EN_C } from './locales-en-c';
import { EN_D } from './locales-en-d';
import { EN_E } from './locales-en-e';

const EN_ALL: Record<string, string> = { ...EN_A, ...EN_B, ...EN_C, ...EN_D, ...EN_E, ...EN };

export type Locale = 'zh-CN' | 'zh-TW' | 'en';
export const DEFAULT_LOCALE: Locale = 'zh-CN';
export const LOCALE_STORAGE_KEY = 'mm_locale';

export const LOCALES: Array<{ value: Locale; nativeLabel: string }> = [
  { value: 'zh-CN', nativeLabel: '简体中文' },
  { value: 'zh-TW', nativeLabel: '繁體中文' },
  { value: 'en', nativeLabel: 'English' },
];

/** Keyed by the Simplified Chinese source string (identity for zh-CN). */
const ZH_TW_PHRASES: Array<[string, string]> = [
  ['设置', '設定'], ['登录', '登入'], ['搜索', '搜尋'], ['数据', '資料'], ['数据库', '資料庫'],
  ['简体中文', '簡體中文'], ['繁体中文', '繁體中文'], ['视频', '影片'], ['质量', '品質'],
  ['信息', '資訊'], ['默认', '預設'], ['文件', '檔案'], ['目录', '目錄'], ['网络', '網路'],
  ['服务器', '伺服器'], ['用户', '使用者'], ['密码', '密碼'], ['加载', '載入'], ['正在', '正在'],
  ['没有', '沒有'], ['不支持', '不支援'], ['支持', '支援'], ['创建', '建立'], ['删除', '刪除'],
  ['添加', '新增'], ['编辑', '編輯'], ['保存', '儲存'], ['确定', '確定'], ['取消', '取消'],
  ['筛选', '篩選'], ['上传', '上傳'], ['下载', '下載'], ['重启', '重新啟動'], ['扫描', '掃描'],
  ['整理', '整理'], ['刮削', '刮削'], ['重命名', '重新命名'], ['演员', '演員'], ['剧集', '劇集'],
  ['电视剧', '電視劇'], ['电影', '電影'], ['首页', '首頁'], ['主页', '主頁'], ['上一页', '上一頁'],
  ['下一页', '下一頁'], ['末页', '末頁'], ['每页', '每頁'], ['语言', '語言'], ['外观', '外觀'],
  ['主题', '佈景主題'], ['浅色', '淺色'], ['深色', '深色'], ['开启', '開啟'], ['关闭', '關閉'],
  ['启用', '啟用'], ['禁用', '停用'], ['清空', '清空'], ['复制', '複製'], ['粘贴', '貼上'],
  ['成功', '成功'], ['失败', '失敗'], ['错误', '錯誤'], ['警告', '警告'], ['需要', '需要'],
  ['选择', '選擇'], ['全部', '全部'], ['没有找到', '找不到'], ['暂无', '暫無'], ['尚未', '尚未'],
  ['开始', '開始'], ['结束', '結束'], ['完成', '完成'], ['进行中', '進行中'], ['处理中', '處理中'],
  ['刷新', '重新整理'], ['重新', '重新'], ['当前', '目前'], ['状态', '狀態'], ['类型', '類型'],
  ['排序', '排序'], ['升序', '升序'], ['降序', '降序'], ['年份', '年份'], ['标题', '標題'],
  ['名称', '名稱'], ['简介', '簡介'], ['评分', '評分'], ['大小', '大小'], ['时间', '時間'],
  ['路径', '路徑'], ['地址', '地址'], ['连接', '連線'], ['配置', '設定'], ['规则', '規則'],
  ['日志', '日誌'], ['备份', '備份'], ['恢复', '復原'], ['还原', '復原'], ['导入', '匯入'],
  ['导出', '匯出'], ['预览', '預覽'], ['详情', '詳情'], ['返回', '返回'], ['退出', '登出'],
  ['账号', '帳號'], ['账户', '帳戶'], ['我的', '我的'], ['喜欢', '喜歡'], ['收藏', '收藏'],
  ['组织', '組織'], ['公司', '公司'], ['平台', '平台'], ['人员', '人員'], ['人物', '人物'],
  ['季度', '季'], ['季节', '季'], ['特别篇', '特別篇'], ['分集', '分集'], ['单集', '單集'],
  ['主题曲', '主題曲'], ['字幕', '字幕'], ['海报', '海報'], ['图片', '圖片'], ['缓存', '快取'],
  ['清理', '清理'], ['检测', '偵測'], ['探测', '探測'], ['部署', '部署'], ['环境', '環境'],
  ['权限', '權限'], ['管理员', '管理員'], ['访客', '訪客'], ['只读', '唯讀'], ['同步', '同步'],
  ['强制', '強制'], ['重试', '重試'], ['查询', '查詢'], ['重置', '重置'], ['请先', '請先'],
  ['请登录', '請登入'], ['请输入', '請輸入'], ['输入', '輸入'], ['点击', '點擊'], ['勾选', '勾選'],
  ['未找到', '找不到'], ['未命名', '未命名'], ['未知', '未知'], ['异常', '異常'], ['已整理', '已整理'],
  ['缺图', '缺圖'], ['待整理', '待整理'], ['系列电影', '系列電影'], ['分辨率', '解析度'],
  ['音频', '音訊'], ['编码', '編碼'], ['时长', '時長'], ['小时', '小時'], ['分钟', '分鐘'], ['秒', '秒'],
];

function toTraditional(text: string): string {
  let out = text;
  for (const [zh, tw] of ZH_TW_PHRASES) out = out.split(zh).join(tw);
  // character-level fallback for remaining common simplified glyphs
  const charMap: Record<string, string> = {
    '库': '庫', '数': '數', '换': '換', '们': '們', '说': '說', '账': '帳',
    '页': '頁', '设': '設', '录': '錄', '户': '戶', '号': '號', '传': '傳', '询': '詢', '删': '刪',
    '确': '確', '认': '認', '启': '啟', '关': '關', '闭': '閉', '载': '載', '败': '敗', '错': '錯',
    '误': '誤', '发': '發', '后': '後', '里': '裡', '个': '個', '为': '為', '时': '時', '国': '國',
    '现': '現', '将': '將', '间': '間', '问': '問', '题': '題', '点': '點', '类': '類', '经': '經',
    '济': '濟', '动': '動', '员': '員', '运': '運', '远': '遠', '过': '過', '进': '進', '联': '聯',
    '络': '絡', '续': '續', '线': '線', '统': '統', '计': '計', '规': '規', '范': '範', '议': '議',
    '论': '論', '识': '識', '记': '記', '让': '讓', '讲': '講', '话': '話', '语': '語', '该': '該',
    '详': '詳', '细': '細', '组': '組', '结': '結', '构': '構', '给': '給', '维': '維', '护': '護',
    '显': '顯', '示': '示', '则': '則', '简': '簡', '单': '單', '复': '複', '杂': '雜', '办': '辦',
    '门': '門', '闻': '聞', '阅': '閱', '读': '讀', '达': '達', '连': '連', '转': '轉', '输': '輸',
    '边': '邊', '择': '擇', '围': '圍', '图': '圖', '园': '園', '圆': '圓', '场': '場', '软': '軟',
    '轻': '輕', '轮': '輪', '辑': '輯', '较': '較', '应': '應', '当': '當', '还': '還', '这': '這',
    '迟': '遲', '迅': '迅', '寻': '尋', '邮': '郵', '部': '部', '邻': '鄰', '释': '釋', '重': '重',
    '额': '額', '风': '風', '飞': '飛', '链': '鏈', '锁': '鎖', '销': '銷', '镜': '鏡', '钟': '鐘',
    '铁': '鐵', '铃': '鈴', '铅': '鉛', '铭': '銘', '锤': '錘', '键': '鍵', '锉': '銼', '锦': '錦',
    '镭': '鐳', '镇': '鎮', '锈': '鏽', '长': '長', '阁': '閣', '闲': '閒', '对': '對', '会': '會',
    '积': '積', '称': '稱', '秘': '祕', '税': '稅', '种': '種', '稳': '穩', '程': '程', '专': '專',
    '层': '層', '届': '屆', '屉': '屉', '属': '屬', '屿': '嶼', '屹': '屹', '岁': '歲', '历': '歷',
    '归': '歸', '离': '離', '秧': '秧', '稔': '稔', '窥': '窺', '窝': '窩', '窜': '竄', '窿': '窿',
    '窖': '窖', '窗': '窗', '窘': '窘', '窟': '窟', '窒': '窒', '电': '電', '视': '視', '剧': '劇',
    '隐': '隱', '藏': '藏', '标': '標', '签': '籤', '导': '導', '演': '演', '编': '編', '审': '審',
    '核': '核', '验': '驗', '证': '證', '访': '訪', '极': '極', '检': '檢', '测': '測', '业': '業',
    '务': '務', '产': '產', '贸': '貿', '资': '資', '讯': '訊', '品': '品', '质': '質', '量': '量',
    '试': '試', '果': '果', '划': '劃', '别': '別', '击': '擊', '双': '雙', '内': '內', '容': '容',
    '块': '塊', '项': '項', '预': '預', '览': '覽', '调': '調', '整': '整', '置': '置', '备': '備',
    '份': '份', '制': '製', '码': '碼', '解': '解', '压': '壓', '缩': '縮', '扩': '擴', '展': '展',
    '名': '名', '查': '查', '修': '修', '改': '改', '变': '變', '更': '更', '新': '新', '升': '升',
    '级': '級', '卸': '卸', '装': '裝', '安': '安', '全': '全', '防': '防', '火': '火', '墙': '牆',
    '端': '端', '口': '口', '服': '服', '器': '器', '客': '客', '协': '協', '请': '請', '求': '求',
    '响': '響', '超': '超', '接': '接', '断': '斷', '开': '開', '停': '停', '止': '止', '暂': '暫',
    '继': '繼', '终': '終', '退': '退', '出': '出', '登': '登', '陆': '陸', '注': '註', '册': '冊',
    '找': '找', '回': '回', '密': '密', '忘': '忘', '取': '取', '消': '消', '提': '提', '交': '交',
    '保': '保', '存': '存', '添': '添', '加': '加', '除': '除', '移': '移', '剪': '剪', '切': '切',
    '粘': '粘', '贴': '貼', '拖': '拖', '拽': '拽', '放': '放', '收': '收', '赞': '讚', '踩': '踩',
    '评': '評', '分': '分', '享': '享', '推': '推', '荐': '薦', '热': '熱', '报': '報', '道': '道',
    '广': '廣', '告': '告', '营': '營', '宣': '宣', '牌': '牌', '市': '市', '研': '研', '竞': '競',
    '争': '爭', '手': '手', '路': '路', '方': '方', '案': '案', '上': '上', '布': '布', '版': '版',
    '本': '本', '日': '日', '志': '誌', '史': '史', '析': '析', '表': '表', '入': '入', '批': '批',
    '处': '處', '理': '理', '自': '自', '化': '化', '流': '流', '逻': '邏', '判': '判', '条': '條',
    '件': '件', '触': '觸', '监': '監', '控': '控', '警': '警', '阈': '閾', '值': '值',
  };
  let result = '';
  for (const ch of out) result += charMap[ch] ?? ch;
  return result;
}

type Vars = Record<string, string | number> | Array<string | number>;

function interpolate(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, key: string) => {
    const v = Array.isArray(vars) ? vars[Number(key)] : vars[key];
    return v === undefined ? m : String(v);
  });
}

export function translateWith(locale: Locale, zh: string, vars?: Vars): string {
  if (locale === 'en') return interpolate(EN_ALL[zh] ?? zh, vars);
  if (locale === 'zh-TW') return interpolate(toTraditional(zh), vars);
  return interpolate(zh, vars);
}

let currentLocale: Locale = DEFAULT_LOCALE;

export function getCurrentLocale(): Locale {
  return currentLocale;
}

export function tr(zh: string, vars?: Vars): string {
  return translateWith(currentLocale, zh, vars);
}

export function storedLocale(): Locale {
  try {
    const v = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (v === 'zh-CN' || v === 'zh-TW' || v === 'en') return v;
  } catch {
    // ignore storage failures
  }
  return DEFAULT_LOCALE;
}

interface I18nCtx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (zh: string, vars?: Vars) => string;
}

const Ctx = createContext<I18nCtx>({
  locale: DEFAULT_LOCALE,
  setLocale: () => undefined,
  t: (zh, vars) => translateWith(DEFAULT_LOCALE, zh, vars),
});

export function useI18n(): I18nCtx {
  return useContext(Ctx);
}

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    const l = storedLocale();
    currentLocale = l;
    return l;
  });

  useEffect(() => {
    currentLocale = locale;
    try {
      document.documentElement.setAttribute('lang', locale);
    } catch {
      // ignore
    }
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // ignore storage failures
    }
  }, [locale]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === LOCALE_STORAGE_KEY && (e.newValue === 'zh-CN' || e.newValue === 'zh-TW' || e.newValue === 'en')) {
        currentLocale = e.newValue;
        setLocaleState(e.newValue);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setLocale = useCallback((l: Locale) => {
    currentLocale = l;
    setLocaleState(l);
  }, []);

  const value = useMemo<I18nCtx>(
    () => ({
      locale,
      setLocale,
      t: (zh: string, vars?: Vars) => translateWith(locale, zh, vars),
    }),
    [locale, setLocale],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
