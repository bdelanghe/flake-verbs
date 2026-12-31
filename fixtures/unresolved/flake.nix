{
  inputs.nowhere.follows = "nolock/absent";
  inputs.nolock.url = "github:o/nolock";
  outputs = { self, nowhere, nolock }: { };
}
