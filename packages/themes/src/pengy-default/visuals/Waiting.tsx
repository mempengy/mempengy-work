/** The logo penguin alone, breathing and glancing around: it waits for a message. Line only, in the text color. */
export function Waiting({ size = 17 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="5 3 25 25" aria-hidden="true" className="shrink-0">
      <g className="wait-breathe">
        <g fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9.5 26.2C6.5 23.2 6.8 16.2 9.8 11.6C11.8 8.4 14.2 5.6 17.8 5.6C21 5.6 22.8 7.6 22.8 10.2C22.8 12 22 13 23.2 15.2C25.2 18.8 25.2 23.2 22.4 26.2" />
          <path d="M13.5 14.5C11.2 17.2 11.6 21.2 14.8 23" />
          <path d="M8.8 26.2H23.2" />
        </g>
        <path d="M22.5 8.8L27.4 10.2L22.5 11.7Z" fill="#f59e0b" />
        <circle className="wait-eye" cx="19.2" cy="9.3" r="1.4" fill="currentColor" />
      </g>
    </svg>
  );
}
