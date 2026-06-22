export default function Home() {
  return (
    <main style={{ fontFamily: "system-ui", padding: "2rem" }}>
      <h1>HRIS Platform</h1>
      <p>Phase 1 scaffold — database layer and tenant provisioning.</p>
      <p>
        Check <code>/api/health/db</code> to verify the MongoDB connection.
      </p>
    </main>
  );
}
