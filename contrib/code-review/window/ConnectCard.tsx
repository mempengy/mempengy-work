import { Button } from '@/components/ui/button';
import { copy } from '../copy';

export function ConnectCard({ title, body, onSignIn }: { title: string; body: string; onSignIn: () => void }) {
  return (
    <div class="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card px-6 py-10 text-center">
      <div class="text-sm font-semibold">{title}</div>
      <p class="max-w-md text-xs text-muted-foreground">{body}</p>
      <Button size="sm" onClick={onSignIn}>
        {copy.remote.signIn}
      </Button>
    </div>
  );
}
