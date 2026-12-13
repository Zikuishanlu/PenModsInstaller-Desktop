/**
 * 视频下载队列
 *
 * 任务的生命周期：queued → resolving → downloading →（1080P：merging）→ done
 * 主进程的 `bili-download` 是「启动即返回」，真正的完成靠进度事件，
 * 所以这里用 waiter 把事件转成 Promise。
 *
 * 1080P 要下两条轨（video / audio），各自一个 IPC 任务号（`<taskId>#v` / `#a`），
 * 进度合并到同一行显示，两条都下完再调 `bili-merge`。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  describeBiliError,
  pickAudioTrack,
  pickVideoTrack,
  videoFileName,
  type BiliQuality,
  type BiliTask,
  type BiliVideoInfo,
} from '../../lib/bilibili';
import { getBiliBridge, requireBili } from '../../lib/bili-client';
import { getSecret, SESSDATA_KEY } from '../../lib/secret-store';

/** 下载/合并在主进程里的最长等待（一小时，够下完任何一部视频） */
const WAIT_TIMEOUT = 60 * 60 * 1000;

export function joinPath(dir: string, name: string): string {
  const sep = dir.includes('\\') ? '\\' : '/';
  return dir.replace(/[\\/]+$/, '') + sep + name;
}

export function baseName(p: string): string {
  const parts = String(p).split(/[\\/]/);
  return parts[parts.length - 1] || 'video.mp4';
}

interface Waiter {
  resolve: (path: string) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface UseTasksOptions {
  dir: string;
  parallel: number;
}

export function useBiliTasks({ dir, parallel }: UseTasksOptions) {
  const [tasks, setTasks] = useState<BiliTask[]>([]);
  const tasksRef = useRef<BiliTask[]>(tasks);
  tasksRef.current = tasks;
  const startedRef = useRef<Set<string>>(new Set());
  const waitersRef = useRef<Map<string, Waiter>>(new Map());
  const subsRef = useRef<Map<string, Record<string, { received: number; total: number }>>>(new Map());
  /** taskId → 解析结果（文件名要用标题） */
  const metaRef = useRef<Map<string, BiliVideoInfo>>(new Map());
  const dirRef = useRef(dir);
  dirRef.current = dir;

  const patch = useCallback((taskId: string, p: Partial<BiliTask>) => {
    setTasks((prev) => prev.map((t) => (t.taskId === taskId ? { ...t, ...p } : t)));
  }, []);

  const settle = useCallback((id: string, err: Error | null, path?: string) => {
    const w = waitersRef.current.get(id);
    if (!w) return;
    waitersRef.current.delete(id);
    clearTimeout(w.timer);
    if (err) w.reject(err);
    else w.resolve(path || '');
  }, []);

  /** 订阅主进程进度；任务完成/失败会顺带唤醒等待者 */
  useEffect(() => {
    const bili = getBiliBridge();
    if (!bili) return;
    return bili.onProgress((e) => {
      const [base, kind] = String(e.taskId).split('#');

      if (!kind) {
        patch(base, {
          phase: e.phase,
          pct: e.pct ?? 0,
          received: e.received ?? 0,
          total: e.total ?? 0,
          ...(e.path ? { localPath: e.path } : {}),
          ...(e.error ? { error: describeBiliError(e.error) } : {}),
          ...(typeof e.merged === 'boolean' ? { merged: e.merged } : {}),
        });
        if (e.phase === 'done') settle(base, null, e.path);
        else if (e.phase === 'failed' || e.phase === 'cancelled') {
          settle(base, new Error(e.error || (e.phase === 'cancelled' ? '已取消' : '下载失败')));
        }
        return;
      }

      // 1080P 的两条轨：合成一行
      const parts = subsRef.current.get(base) || {};
      if (e.phase !== 'cancelled') parts[kind] = { received: e.received ?? 0, total: e.total ?? 0 };
      subsRef.current.set(base, parts);

      if (e.phase === 'failed' || e.phase === 'cancelled') {
        settle(e.taskId, new Error(e.error || '下载失败'));
        return;
      }
      if (e.phase === 'done') {
        settle(e.taskId, null, e.path);
        return;
      }
      const list = Object.values(parts);
      const received = list.reduce((s, x) => s + x.received, 0);
      const total = list.reduce((s, x) => s + x.total, 0);
      patch(base, {
        phase: 'downloading',
        received,
        total,
        pct: total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0,
      });
    });
  }, [patch, settle]);

  const waitFor = useCallback((id: string) => {
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        waitersRef.current.delete(id);
        reject(new Error('下载超时，请重试'));
      }, WAIT_TIMEOUT);
      waitersRef.current.set(id, { resolve, reject, timer });
    });
  }, []);

  const start = useCallback(
    async (task: BiliTask) => {
      if (startedRef.current.has(task.taskId)) return;
      startedRef.current.add(task.taskId);
      const bili = requireBili();
      const targetDir = dirRef.current;
      const info = metaRef.current.get(task.taskId);

      try {
        patch(task.taskId, { phase: 'resolving', error: undefined });
        // 1080P 需要登录态；720P 匿名就够，别把 Cookie 多发一次
        const sessdata = task.qn >= 80 ? (await getSecret(SESSDATA_KEY)) || undefined : undefined;
        const play = await bili.playurl({ bvid: task.bvid, cid: task.cid, qn: task.qn, sessdata });
        const fileName = videoFileName(info || { title: task.title, bvid: task.bvid } as BiliVideoInfo, task.page, task.qn);

        if (play.mode === 'durl') {
          const done = waitFor(task.taskId);
          await bili.download({
            taskId: task.taskId,
            bvid: task.bvid,
            cid: task.cid,
            qn: task.qn,
            dir: targetDir,
            fileName,
          });
          const path = await done;
          patch(task.taskId, { phase: 'done', pct: 100, localPath: path, merged: true });
          return;
        }

        // DASH：1080P 必须双轨 + 本地合并
        const video = play.tracks ? pickVideoTrack(play.tracks.video, play.quality) : undefined;
        const audio = play.tracks ? pickAudioTrack(play.tracks.audio) : undefined;
        if (!video || !audio) throw new Error('没拿到这个画质的轨道，重新登录后再试');

        const vId = `${task.taskId}#v`;
        const aId = `${task.taskId}#a`;
        const vDone = waitFor(vId);
        const aDone = waitFor(aId);
        patch(task.taskId, { phase: 'downloading', pct: 0 });
        await Promise.all([
          bili.download({
            taskId: vId, bvid: task.bvid, cid: task.cid, qn: task.qn,
            track: 'video', trackId: video.id, dir: targetDir, fileName,
          }),
          bili.download({
            taskId: aId, bvid: task.bvid, cid: task.cid, qn: task.qn,
            track: 'audio', trackId: audio.id, dir: targetDir, fileName,
          }),
        ]);
        const [videoPath, audioPath] = await Promise.all([vDone, aDone]);

        patch(task.taskId, { phase: 'merging', pct: 100 });
        const merged = await bili.merge({
          videoPath, audioPath, outPath: joinPath(targetDir, fileName), taskId: task.taskId,
        });
        if (merged.merged && merged.path) {
          patch(task.taskId, { phase: 'done', pct: 100, localPath: merged.path, merged: true });
        } else {
          // 没 ffmpeg 就把两条轨留着（别静默丢文件），由 UI 提示
          patch(task.taskId, { phase: 'done', pct: 100, localPath: videoPath, merged: false });
        }
      } catch (e) {
        patch(task.taskId, { phase: 'failed', error: describeBiliError(e) });
      }
    },
    [patch, waitFor],
  );

  /** 有排队中的任务、且并发没满就拉起来 */
  useEffect(() => {
    if (!dir) return;
    const running = tasks.filter((t) => t.phase === 'resolving' || t.phase === 'downloading' || t.phase === 'merging').length;
    const slots = Math.max(0, parallel - running);
    if (!slots) return;
    for (const t of tasks.filter((x) => x.phase === 'queued').slice(0, slots)) void start(t);
  }, [tasks, parallel, dir, start]);

  const enqueue = useCallback((info: BiliVideoInfo, page: number, qn: BiliQuality) => {
    const pg = info.pages.find((p) => p.page === page) || info.pages[0];
    const taskId = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    metaRef.current.set(taskId, info);
    const task: BiliTask = {
      taskId,
      bvid: info.bvid,
      cid: pg?.cid || 0,
      page: pg?.page || 1,
      title: info.title,
      part: pg?.part || `P${pg?.page || 1}`,
      qn,
      phase: 'queued',
      pct: 0,
      received: 0,
      total: 0,
    };
    setTasks((prev) => [task, ...prev]);
    return task.taskId;
  }, []);

  const cancel = useCallback(async (taskId: string) => {
    const bili = getBiliBridge();
    await bili?.cancel({ taskId }).catch(() => {});
    await bili?.cancel({ taskId: `${taskId}#v` }).catch(() => {});
    await bili?.cancel({ taskId: `${taskId}#a` }).catch(() => {});
    settle(taskId, new Error('已取消'));
    settle(`${taskId}#v`, new Error('已取消'));
    settle(`${taskId}#a`, new Error('已取消'));
    patch(taskId, { phase: 'cancelled', error: '已取消' });
  }, [patch, settle]);

  const remove = useCallback(async (taskId: string) => {
    await cancel(taskId);
    startedRef.current.delete(taskId);
    subsRef.current.delete(taskId);
    metaRef.current.delete(taskId);
    setTasks((prev) => prev.filter((t) => t.taskId !== taskId));
  }, [cancel]);

  const retry = useCallback((taskId: string) => {
    startedRef.current.delete(taskId);
    subsRef.current.delete(taskId);
    patch(taskId, { phase: 'queued', pct: 0, received: 0, total: 0, error: undefined });
  }, [patch]);

  /** 推送结果回写（页面负责真正推文件） */
  const markPushed = useCallback((taskId: string, pushed: boolean, error?: string) => {
    patch(taskId, { pushed, ...(error ? { error } : {}) });
  }, [patch]);

  return { tasks, enqueue, cancel, remove, retry, markPushed, patch };
}
