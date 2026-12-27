import Link from "next/link";
import { Wordmark } from "@/components/wordmark";

export default function NotFound() {
  return (
    <main className="wrap grid min-h-dvh content-center gap-4">
      <title>This page does not exist | PaySync</title>
      <Wordmark />
      <h1 className="display mt-6 text-4xl">This page does not exist</h1>
      <p className="text-ink-2">The address may be mistyped, or the page may have moved.</p>
      <Link href="/" className="w-fit underline underline-offset-4">Go to the home page</Link>
    </main>
  );
}
