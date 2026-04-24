import App from "@/components/App";
import { getAllPlaces } from "@/lib/data-source";

export const dynamic = "force-dynamic";

export default function Home() {
  const places = getAllPlaces();
  return <App initialPlaces={places} />;
}
