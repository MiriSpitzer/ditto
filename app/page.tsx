import Image from "next/image";

export default function Home() {
  return (
    <div className="flex flex-1 flex-col bg-zinc-50 font-sans dark:bg-black">
      <header className="border-b border-zinc-200 bg-white px-4 py-3 sm:px-6 dark:border-zinc-800">
        {/* Logo_light.png has a lot of white padding; crop to the logo itself. */}
        <div className="relative h-10 w-[153px] overflow-hidden">
          <Image
            src="/Logo_light.png"
            alt="Logo"
            width={310}
            height={197}
            priority
            className="absolute max-w-none"
            style={{ left: -81, top: -78 }}
          />
        </div>
      </header>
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
