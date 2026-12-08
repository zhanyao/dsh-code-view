package com.example.config;

/** Reads a config key through an annotation placeholder. */
public class TimeoutJob {

  @Value("${app.timeout:10}")
  private int timeout;

  public int getTimeout() {
    return timeout;
  }
}
