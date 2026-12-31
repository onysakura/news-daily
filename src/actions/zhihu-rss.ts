import axios from 'axios';
import { Octokit } from '@octokit/action';

const octokit = new Octokit();
const [owner, repo] = process.env.GITHUB_REPOSITORY!.split('/');

interface HotItem {
    title: string;
    link: string;
    description: string;
    pubDate: string;
    guid: string;
}

interface MobileHotItem {
    target?: {
        title?: string;
        excerpt?: string;
        url?: string;
        created?: number;
    };
    detail_text?: string;
}

interface WebHotItem {
    target?: {
        title_area?: { text?: string };
        excerpt_area?: { text?: string };
        metrics_area?: { text?: string };
        link?: { url?: string };
    };
}

// 避免 GitHub 把标题和摘要里的 @xxx 识别为提及
const escapeMentions = (text: string) => text.replace(/@/g, '@\u200B');

// 问题 ID 可能超过 2^53，不能直接用 target.id（JSON.parse 会丢精度），从 URL 中按字符串取
const buildQuestionLink = (url?: string) => {
    const id = String(url ?? '').match(/\/questions?\/(\d+)/)?.[1];
    return id ? `https://www.zhihu.com/question/${id}` : '';
};

// 主接口：知乎 App 端热榜，免登录，返回顺序即热榜顺序
const fetchMobileHotList = async (): Promise<HotItem[]> => {
    const { data } = await axios.get<{ data?: MobileHotItem[] }>('https://api.zhihu.com/topstory/hot-list?limit=30', {
        headers: {
            'Accept': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
        },
        timeout: 15000
    });
    const list: HotItem[] = [];
    for (const item of data?.data ?? []) {
        const target = item.target;
        const link = buildQuestionLink(target?.url);
        if (!target?.title || !link) {
            continue;
        }
        list.push({
            title: escapeMentions(target.title),
            link,
            description: escapeMentions([item.detail_text, target.excerpt].filter(Boolean).join('\n\n')).substring(0, 1000),
            pubDate: target.created ? new Date(target.created * 1000).toUTCString() : '',
            guid: link
        });
    }
    return list;
};

// 备用接口：知乎网页端热榜（不返回题目创建时间，pubDate 留空）
const fetchWebHotList = async (): Promise<HotItem[]> => {
    const { data } = await axios.get<{ data?: WebHotItem[] }>('https://www.zhihu.com/api/v3/feed/topstory/hot-list-web?limit=30&desktop=true', {
        headers: {
            'Accept': 'application/json',
            'Referer': 'https://www.zhihu.com/hot',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
        },
        timeout: 15000
    });
    const list: HotItem[] = [];
    for (const item of data?.data ?? []) {
        const target = item.target;
        const link = buildQuestionLink(target?.link?.url);
        if (!target?.title_area?.text || !link) {
            continue;
        }
        list.push({
            title: escapeMentions(target.title_area.text),
            link,
            description: escapeMentions([target.metrics_area?.text, target.excerpt_area?.text].filter(Boolean).join('\n\n')).substring(0, 1000),
            pubDate: '',
            guid: link
        });
    }
    return list;
};

const fetchData = async (): Promise<HotItem[]> => {
    console.log('start fetching zhihu hot list');
    try {
        const list = await fetchMobileHotList();
        if (list.length > 0) {
            console.log(`fetched ${list.length} items from api.zhihu.com`);
            return list;
        }
        console.warn('api.zhihu.com returned no items, falling back to www.zhihu.com');
    } catch (e) {
        console.warn('api.zhihu.com failed, falling back to www.zhihu.com', e);
    }
    try {
        const list = await fetchWebHotList();
        if (list.length > 0) {
            console.log(`fetched ${list.length} items from www.zhihu.com`);
            return list;
        }
        console.warn('www.zhihu.com returned no items');
    } catch (e) {
        console.warn('www.zhihu.com failed', e);
    }
    return [];
};

const formatPubDate = (pubDate: string) => {
    const timestamp = Date.parse(pubDate);
    if (Number.isNaN(timestamp)) {
        return '';
    }
    return new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().substring(0, 19).replace('T', ' ');
};

const run = async (date: Date) => {
    console.log(date);
    const res = await fetchData();
    if (res.length === 0) {
        throw new Error('知乎热榜为空，未创建 issue');
    }
    let title = date.toISOString().substring(0, 10) + ' Zhihu RSS';
    let labels = ['zhihu'];
    let body = `知乎热榜 ${date.toISOString().substring(0, 10)} 更新`;
    const { data } = await octokit.issues.create({ owner, repo, title, body, labels });
    console.log(data);
    let issue_number = data.number;
    for (let item of res) {
        body = `### [${item.title}](${item.guid})\n`;
        const pubDate = formatPubDate(item.pubDate);
        if (pubDate) {
            body += '`' + pubDate + '`\n\n';
        }
        body += `${item.description}\n\n`;
        await octokit.issues.createComment({ owner, repo, issue_number, body });
    }
};

run(new Date()).catch((err) => {
    throw err;
});
