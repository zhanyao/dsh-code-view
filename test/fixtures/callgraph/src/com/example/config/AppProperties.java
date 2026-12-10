package com.example.config;

/** Prefix binding fixture: fields become concrete config keys. */
@ConfigurationProperties(prefix = "app")
public class AppProperties {

  private int timeout;

  private int maxRetries;
}
