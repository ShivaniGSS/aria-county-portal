// The ARIA mark, at the far end of every header: it opens the road's first page.
import mark from '../assets/aria-mark.png'

export const Mark = ({ href }: { href: string }) => (
  <a className="hdr__aria" href={href} aria-label="ARIA, road summary" title="Road summary">
    <img src={mark} alt="" width={31} height={22} />
  </a>
)
