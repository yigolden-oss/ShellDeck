var builder = DistributedApplication.CreateBuilder(args);
var backend = builder.AddProject<Projects.ShellDeck>("shelldeck").WithHttpHealthCheck("/health");
builder.AddViteApp("client", "../ShellDeck.Client")
    .WithHttpEndpoint(port: 5173).WithReference(backend).WaitFor(backend);
builder.Build().Run();
