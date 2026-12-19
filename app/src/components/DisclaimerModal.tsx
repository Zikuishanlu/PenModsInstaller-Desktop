// DisclaimerModal — 使用须知 & 免责声明弹窗，每次打开页面都会展示

import { useRef, useState, useEffect, useCallback } from 'react';
import { BRAND } from '../lib/branding';

interface DisclaimerModalProps {
  onAccept: () => void;
}

export function DisclaimerModal({ onAccept }: DisclaimerModalProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [scrollPct, setScrollPct] = useState(0);
  const reached = scrollPct >= 99;

  const onScroll = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    const pct = Math.min(100, Math.round(
      (el.scrollTop / (el.scrollHeight - el.clientHeight)) * 100
    ));
    setScrollPct(isNaN(pct) ? 100 : pct);
  }, []);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    onScroll(); // initial calc in case content fits without scroll
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [onScroll]);

  // SVG 环形进度条参数
  const r = 9.5;
  const circ = 2 * Math.PI * r;
  const offset = circ - (scrollPct / 100) * circ;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#232b37]/45 p-4 backdrop-blur-md"
      style={{ overscrollBehavior: 'contain' }}>
      <div className="glass-strong flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-[24px]">
        {/* Header */}
        <div className="flex flex-shrink-0 items-center gap-3 border-b border-[#eef0f5] px-6 pb-3.5 pt-5">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl border border-[#f6e0b8] bg-gradient-to-br from-[#fff5e2] to-[#fffdf7] text-[#d98a1f] shadow-sm">
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3v3m0 12v3M5.3 7.7l2.1 2.1m9.3-2.1l-2.1 2.1M3 12h3m12 0h3" />
              <path d="M8 12h8l-2 4H10l-2-4z" />
            </svg>
          </div>
          <div>
            <h2 className="text-[15px] font-semibold text-[#38414f]">使用须知 &amp; 免责声明</h2>
            <p className="text-[11px] text-[#8a92a0]">请仔细阅读以下条款后再使用本工具</p>
          </div>
        </div>

        {/* Scrollable body */}
        <div ref={bodyRef} className="flex-1 overflow-y-auto px-6 py-4 space-y-4 text-sm text-[#4b5565] leading-relaxed">
          {/* 风险提示 */}
          <div className="rounded-2xl border border-[#f6d5d5] bg-[#fdeeee] p-4">
            <p className="font-semibold text-red-700 text-xs mb-1.5 flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-red-500 inline-block" />
              风险提示
            </p>
            <p className="text-xs text-red-600 leading-relaxed">
              本工具会修改词典笔系统文件（替换系统应用、注入动态库、修改系统分区），
              操作不当或意外中断可能导致设备变砖、功能异常、数据丢失、保修失效等<strong className="text-red-700">不可逆后果</strong>。
            </p>
          </div>

          {/* 免责条款 */}
          <Section title="免责条款">
            <ul className="space-y-1.5">
              <Li>本工具基于 <Link href="https://github.com/PenUniverse/PenMods">PenUniverse/PenMods</Link> 修改，仅供学习研究使用，严禁用于商业用途。</Li>
              <Li>作者不对软件完整性、适用性、可靠性做任何明示或暗示的保证。</Li>
              <Li>使用本工具造成的任何直接或间接损失（包括但不限于设备损坏、数据丢失、功能异常），作者不承担任何责任。</Li>
              <Li>使用本工具即表示您理解并接受上述所有风险，自行承担一切后果。</Li>
              <Li>本项目与网易有道无任何关联，用户如因使用本工具违反有道用户协议而导致账号/设备受限，作者不承担任何责任。</Li>
            </ul>
          </Section>

          {/* 使用守则 */}
          <Section title="使用守则">
            <ul className="space-y-1.5">
              <Li>请确保设备电量充足（建议 &gt;50%），安装过程中不要拔线或关机。</Li>
              <Li>安装前建议备份重要数据（单词本、学习记录可通过系统设置备份）。</Li>
              <Li>如安装后屏幕不可用，长按电源键强制关机再开机即可恢复。</Li>
              <Li>本工具为开源项目，请从官方渠道（GitHub）获取，谨防恶意修改版。</Li>
              <Li>禁止将本工具用于任何违法或违反有道词典笔用户协议的行为。</Li>
              <Li>仅支持有道词典笔二代（YDP02x）和三代（YDPG3），其他型号请勿尝试。</Li>
            </ul>
          </Section>

          {/* 知识产权声明 */}
          <Section title="知识产权声明">
            <ul className="space-y-1.5">
              <Li>本项目是<strong className="text-[#38414f]">第三方独立开源项目</strong>，与网易有道公司（NetEase Youdao）及其关联公司<strong className="text-[#38414f]">无任何隶属关系</strong>，也未获其官方授权或认可。</Li>
              <Li>「有道」「Youdao」「有道词典笔」等商标、品牌名称及设备固件版权均属<Link href="https://www.youdao.com">网易有道信息技术（北京）有限公司</Link>所有。</Li>
              <Li>本工具仅提供技术接口层面的辅助安装功能，<strong className="text-[#38414f]">不包含</strong>任何有道词典笔的专有固件代码、逆向工程产物或受版权保护的系统资源。</Li>
              <Li>用户在使用本工具时，应自行遵守有道词典笔的<a href="https://www.youdao.com" target="_blank" rel="noopener" className="text-blue-600 underline underline-offset-2">最终用户许可协议（EULA）</a>及相关法律法规。</Li>
              <Li>若您认为本项目的任何内容侵犯了您的合法权益，请通过下方联系方式或 GitHub 仓库的 Issue 与作者沟通，我们将在核实后尽快处理。</Li>
            </ul>
          </Section>

          {/* 开源协议 */}
          <Section title="开源协议">
            <p className="text-xs text-[#5e6570] leading-relaxed">
              本项目以 <Link href="https://www.gnu.org/licenses/gpl-3.0.html">GNU General Public License v3.0</Link> 在 GitHub 公开发布，
              欢迎查阅源码、提交 Issue 或贡献代码。
            </p>
            <div className="mt-2 flex items-center gap-2 text-xs">
              <a href={BRAND.repo} target="_blank" rel="noopener"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#00a1d6] text-white rounded-xl hover:bg-[#008fc0] transition-colors">
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/></svg>
                {BRAND.author}/PenModsInstaller-Desktop
              </a>
              <span className="text-[#8a92a0]">遵循原项目 <Link href="https://github.com/PenUniverse/PenMods">PenUniverse/PenMods</Link></span>
            </div>
          </Section>

          {(BRAND.contact.qq || BRAND.contact.emails.length > 0) && (
            <Section title="联系作者">
              <div className="text-xs text-[#5e6570] space-y-1">
                {BRAND.contact.qq && (
                  <p>QQ：<span className="font-mono text-[#38414f] font-medium">{BRAND.contact.qq}</span></p>
                )}
                {BRAND.contact.emails.map(mail => (
                  <p key={mail}>
                    邮箱：<a href={`mailto:${mail}`}
                      className="text-blue-600 hover:text-blue-700 underline underline-offset-2">{mail}</a>
                  </p>
                ))}
                <p>
                  GitHub：<Link href={BRAND.repo}>{BRAND.author}</Link>
                </p>
              </div>
            </Section>
          )}

          <p className="text-[11px] text-[#8a92a0] leading-relaxed border-t border-[#e8ebf1] pt-3">
            本工具根据原项目 <Link href="https://github.com/skdkzzx/PenModsInstaller">skdkzzx/PenModsInstaller</Link> 修改而来，
            遵循其 GPL-3.0 许可，并保留原项目全部版权声明。
          </p>

        </div>

        {/* Footer with accept button */}
        <div className="flex-shrink-0 border-t border-[#eef0f5] bg-[#f7f8fb] px-6 pb-5 pt-3.5">
          <button
            disabled={!reached}
            onClick={onAccept}
            className="w-full py-2.5 rounded-full text-sm font-medium transition-all duration-200 flex items-center justify-center gap-3
              disabled:bg-white disabled:text-slate-400 disabled:cursor-not-allowed disabled:border disabled:border-slate-200
              enabled:bg-[#00a1d6] enabled:text-white enabled:hover:bg-[#008fc0] enabled:active:scale-[0.98] enabled:shadow-sm enabled:shadow-blue-200"
          >
            <span>{reached ? '我已阅读并同意以上条款' : '请阅读以上条款'}</span>
            {/* 右侧蓝色圆环进度 */}
            <span className="relative flex items-center justify-center w-5 h-5">
              <svg className="absolute inset-0 w-full h-full -rotate-90" viewBox="0 0 24 24">
                <circle cx="12" cy="12" r={9.5} fill="none" strokeWidth="2"
                  className={reached ? 'stroke-white/30' : 'stroke-slate-200'} />
                <circle cx="12" cy="12" r={9.5} fill="none" strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray={circ}
                  strokeDashoffset={offset}
                  className={reached ? 'stroke-white' : 'stroke-blue-400'} />
              </svg>
              {reached && <span className="text-white text-xs font-bold leading-none">✓</span>}
            </span>
          </button>
          <p className="text-[10px] text-center text-[#8a92a0] mt-2">同意即表示您接受免责声明、使用守则及 GPL-3.0 协议</p>
          <p className="text-[10px] text-center text-[#8a92a0] mt-1">本工具根据原项目 <a href="https://github.com/skdkzzx/PenModsInstaller" target="_blank" rel="noopener" className="text-blue-600 hover:underline">skdkzzx/PenModsInstaller</a> 修改</p>
        </div>
      </div>
    </div>
  );
}

// ── helpers ──

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="font-medium text-[#38414f] text-xs mb-1.5">{title}</p>
      {children}
    </div>
  );
}

function Li({ children }: { children: React.ReactNode }) {
  return (
    <li className="text-xs text-[#5e6570] leading-relaxed flex items-start gap-2">
      <span className="text-slate-300 mt-0.5 flex-shrink-0">·</span>
      <span>{children}</span>
    </li>
  );
}

function Link({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener" className="text-blue-600 hover:text-blue-700 underline underline-offset-2">
      {children}
    </a>
  );
}
