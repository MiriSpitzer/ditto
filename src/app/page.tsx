import { SiteHeader } from "./site-header";

export default function Home() {
  return (
    <div className="flex flex-1 flex-col bg-zinc-50 font-sans dark:bg-black">
      <SiteHeader />
      <div className="flex flex-1 items-center justify-center px-4">
        <main className="w-full max-w-xl rounded-xl border border-zinc-200 bg-white p-8 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-lg leading-8 text-zinc-700 dark:text-zinc-300">
            Hier zal later live de voortgang van het project kunnen worden
            opgevolgd
          </p>
        </main>
      </div>
    </div>
  );
}
