var builder = DistributedApplication.CreateBuilder(args);
var backend = builder.AddDotnetProject("shelldeck", "../ShellDeck/ShellDeck.csproj").WithHttpHealthCheck("/health");
builder.AddViteApp("client", "../ShellDeck.Client")
    .WithHttpEndpoint(port: 5173).WithReference(backend).WaitFor(backend);
builder.Build().Run();
