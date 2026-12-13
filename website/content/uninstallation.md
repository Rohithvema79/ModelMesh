From the release root, close active runtime sessions and run the uninstaller with the same scope used for installation.

```command
node installers/modelmesh-install.mjs uninstall --approve-user
```

For project scope use `--project "PATH_TO_PROJECT"` in place of `--approve-user`. Use the same custom root if you selected one. The installer removes the managed skills and owned version slots. It preserves project state, provider settings, SQLite history and the small launcher/installer record used to reactivate that root.

[Installation and maintenance](/docs/installation)
