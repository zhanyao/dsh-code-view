package com.example.model;

import lombok.Data;

/** Lombok-style entity: the accessors are generated, never parsed. */
@Data
@TableName("t_order")
public class Order {

  private long amount;

  private boolean active;
}
