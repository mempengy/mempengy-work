import { Button } from '@mempengy/ui/components/ui/button';
import { Card } from '@mempengy/ui/components/ui/card';
import { copy } from '@mempengy/shared/features/code-review/copy';

export function ConnectCard({ title, body, onSignIn }: { title: string; body: string; onSignIn: () => void }) {
  return (
    <Card className="flex flex-col items-center gap-3 px-6 py-9 text-center">
      <div className="text-[15px] font-semibold">{title}</div>
      <p className="max-w-sm text-[13px] leading-relaxed text-muted-foreground">{body}</p>
      <Button size="sm" className="mt-0.5" onClick={onSignIn}>
        {copy.remote.signIn}
      </Button>
    </Card>
  );
}
