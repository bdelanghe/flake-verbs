{ config, lib, ... }:
let cfg = config.programs.tool-c; in
{
  imports = [ ./more.nix ]; # a second module, not read
  options.programs.tool-c.enable = lib.mkEnableOption "tool-c";
  config = lib.mkIf cfg.enable { };
}
