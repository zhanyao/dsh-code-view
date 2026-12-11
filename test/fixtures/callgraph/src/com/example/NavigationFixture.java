package com.example;

public class NavigationFixture {
  private final int value;

  public NavigationFixture() {
    this(0);
  }

  public NavigationFixture(int value) {
    this.value = value;
  }

  Runnable selfRef() {
    return this::run;
  }

  Runnable ctorRef() {
    return NavigationFixture::new;
  }

  void run() {
    System.out.println(value);
  }
}